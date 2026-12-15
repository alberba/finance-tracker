import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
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

async function startServer() {
  clientDir = mkdtempSync(join(tmpdir(), 'node-server-'))
  mkdirSync(join(clientDir, '_astro'))
  writeFileSync(join(clientDir, '_astro/rows.Ab12.js'), chunk)
  await precompressDirectory(clientDir)
  const listener = createRequestListener({
    clientDir,
    app: (_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/html',
        'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
        'cache-control': 'no-store',
      })
      res.write(page.slice(0, 100))
      res.end(page.slice(100))
    },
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
})
