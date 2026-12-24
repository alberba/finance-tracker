import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { createRequest } from 'astro/app/node'
import { afterEach, describe, expect, it } from 'vitest'

import { precompressDirectory } from '../../server/precompress.mjs'
import { createRequestListener } from '../../server/request-listener.mjs'

/**
 * Production serves the Node build through `server/node.mjs`. Without it the browser
 * downloaded every chunk and page uncompressed: ~970 kB of JavaScript on a cold dashboard.
 */

const chunk = `export const rows = ${JSON.stringify(Array.from({ length: 400 }, (_, i) => `fila ${i}`))}\n`
const page = `<!doctype html><html><head></head><body>${'<p>Movimiento</p>'.repeat(200)}</body></html>`

let server: Server | undefined
let clientDir: string | undefined

afterEach(() => {
  server?.close()
  if (clientDir) rmSync(clientDir, { recursive: true, force: true })
  server = undefined
  clientDir = undefined
})

const renderPage: RequestListener = (_req, res) => {
  res.writeHead(200, {
    'content-type': 'text/html',
    'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
    'cache-control': 'no-store',
  })
  res.write(page.slice(0, 100))
  res.end(page.slice(100))
}

async function startServer(app = renderPage, publicUrl?: string) {
  clientDir = mkdtempSync(join(tmpdir(), 'node-server-'))
  mkdirSync(join(clientDir, '_astro'))
  writeFileSync(join(clientDir, '_astro/rows.Ab12.js'), chunk)
  await precompressDirectory(clientDir)
  const listener = createRequestListener({
    clientDir,
    app,
    publicUrl,
  })
  server = createServer(listener)
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

function get(port: number, path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>(
    (resolve, reject) => {
      request({ port, path, headers, host: '127.0.0.1' }, (res) => {
        const parts: Buffer[] = []
        res.on('data', (part: Buffer) => parts.push(part))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(parts),
          }),
        )
      })
        .on('error', reject)
        .end()
    },
  )
}

describe('servidor Node de producción', () => {
  it('sirve los chunks del build precomprimidos, inmutables y revalidables por codificación', async () => {
    const port = await startServer()

    const brotli = await get(port, '/_astro/rows.Ab12.js', { 'accept-encoding': 'gzip, br' })
    expect(brotli.status).toBe(200)
    expect(brotli.headers['content-encoding']).toBe('br')
    expect(brotli.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    expect(Number(brotli.headers['content-length'])).toBe(brotli.body.length)
    expect(brotli.body.length).toBeLessThan(chunk.length / 2)
    expect(brotliDecompressSync(brotli.body).toString()).toBe(chunk)

    const identity = await get(port, '/_astro/rows.Ab12.js', { 'accept-encoding': 'identity' })
    expect(identity.headers['content-encoding']).toBeUndefined()
    expect(identity.body.toString()).toBe(chunk)

    const revalidated = await get(port, '/_astro/rows.Ab12.js', {
      'accept-encoding': 'br',
      'if-none-match': String(brotli.headers.etag),
    })
    expect(revalidated.status).toBe(304)
    expect(identity.headers.etag).not.toBe(brotli.headers.etag)
  })

  it('comprime el HTML renderizado sin perder cabeceras ni cookies', async () => {
    const port = await startServer()

    const response = await get(port, '/movimientos', { 'accept-encoding': 'br' })

    expect(response.status).toBe(200)
    expect(response.headers['content-encoding']).toBe('br')
    expect(response.headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2; Path=/'])
    expect(response.headers['cache-control']).toBe('no-store')
    expect(Number(response.headers['content-length'])).toBe(response.body.length)
    expect(brotliDecompressSync(response.body).toString()).toBe(page)
  })

  describe('tamaño del cuerpo', () => {
    const MB = 1024 * 1024
    /** Bytes the app got to read, through the same `Request` Astro builds. */
    let read: number

    async function post(path: string, bytes: number, chunked = false) {
      read = 0
      const port = await startServer(async (req, res) => {
        try {
          for await (const part of createRequest(req).body!) read += part.length
        } catch {
          // Cut at the limit; what matters is how much was read.
        }
        res.end('leído')
      })
      return new Promise<{ status: number; body: string } | 'cortada'>((resolve) => {
        const outgoing = request(
          {
            port,
            path,
            host: '127.0.0.1',
            method: 'POST',
            headers: chunked ? {} : { 'content-length': bytes },
          },
          (res) => {
            let body = ''
            res.on('data', (part: Buffer) => (body += part.toString()))
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
          },
        )
        outgoing.on('error', () => resolve('cortada'))
        for (let sent = 0; sent < bytes; sent += MB)
          outgoing.write(Buffer.alloc(Math.min(MB, bytes - sent)))
        outgoing.end()
      })
    }

    it('los «..» de la ruta no dan a una ruta abierta el tope de la importación', async () => {
      const response = await post('/api/data/import/../../recover-access', 5 * MB)

      expect(response).toMatchObject({ status: 413 })
      expect(read).toBe(0)
    })

    it('una ruta abierta sin sesión rechaza un cuerpo enorme sin leerlo', async () => {
      const response = await post('/api/recover-access', 5 * MB)

      expect(response).toEqual({
        status: 413,
        body: '{"error":"El archivo o los datos enviados superan el máximo de 1 MB."}',
      })
      expect(read).toBe(0)
    })

    it('un cuerpo que no declara su tamaño se corta al llegar al tope', async () => {
      await post('/api/recover-access', 5 * MB, true)

      expect(read).toBeGreaterThan(0)
      expect(read).toBeLessThanOrEqual(MB)
    })

    it('la importación admite una copia de años y dice el máximo cuando no cabe', async () => {
      expect(await post('/api/data/import?mode=replace', 30 * MB)).toMatchObject({ status: 200 })
      expect(read).toBe(30 * MB)

      server?.close()
      expect(await post('/api/data/import?mode=replace', 65 * MB)).toEqual({
        status: 413,
        body: '{"error":"El archivo o los datos enviados superan el máximo de 64 MB."}',
      })
    })

    it('un reporte con sus tres imágenes cabe', async () => {
      expect(await post('/api/issues/report', 9 * MB)).toMatchObject({ status: 200 })
      server?.close()
      expect(await post('/api/reports/12/comments', 9 * MB)).toMatchObject({ status: 200 })
    })
  })

  describe('cabeceras de protección', () => {
    const PROTECTION = {
      'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    }

    it('las llevan las páginas y los ficheros, comprimidos o no', async () => {
      const port = await startServer()

      for (const encoding of ['br', 'identity'])
        for (const path of ['/movimientos', '/_astro/rows.Ab12.js'])
          expect((await get(port, path, { 'accept-encoding': encoding })).headers).toMatchObject(
            PROTECTION,
          )
    })

    it('manda la cabecera que ya fija la página', async () => {
      const port = await startServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html', 'referrer-policy': 'no-referrer' })
        res.end(page)
      })

      for (const encoding of ['br', 'identity'])
        expect(
          (await get(port, '/login', { 'accept-encoding': encoding })).headers['referrer-policy'],
        ).toBe('no-referrer')
    })

    it('solo obliga a usar HTTPS si la app se publica con HTTPS', async () => {
      const port = await startServer(renderPage, 'https://finanzas.example')
      expect((await get(port, '/')).headers['strict-transport-security']).toBe('max-age=2592000')

      server?.close()
      const local = await startServer(renderPage, 'http://localhost:4321')
      expect((await get(local, '/')).headers['strict-transport-security']).toBeUndefined()
    })
  })
})
