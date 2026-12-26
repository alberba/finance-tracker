import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import {
  Agent,
  createServer,
  request,
  type IncomingMessage,
  type RequestListener,
  type Server,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequest } from 'astro/app/node'
import { afterEach, describe, expect, it } from 'vitest'

import { precompressDirectory } from '../../server/precompress.mjs'
import { createRequestListener } from '../../server/request-listener.mjs'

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

  describe('parada', () => {
    let app: ChildProcess | undefined
    const agent = new Agent({ keepAlive: true })

    afterEach(() => {
      agent.destroy()
      app?.kill('SIGKILL')
      app = undefined
    })

    /** `server/node.mjs` over a build whose app answers «uno» and, once the body is in, «dos». */
    async function startApp() {
      clientDir = mkdtempSync(join(tmpdir(), 'node-server-'))
      mkdirSync(join(clientDir, 'client'))
      mkdirSync(join(clientDir, 'server'))
      writeFileSync(
        join(clientDir, 'server/entry.mjs'),
        `import { createServer } from 'node:http'
        export function startServer() {
          const server = createServer((req, res) => {
            res.write('uno ')
            req.on('end', () => res.end('dos')).resume()
          })
          server.listen(0, '127.0.0.1', () => process.send(server.address().port))
          return { server: { server }, done: new Promise(() => {}) }
        }`,
      )
      app = spawn(process.execPath, ['server/node.mjs', clientDir], {
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      })
      const [port] = (await once(app, 'message')) as [number]
      return { app, port, exit: once(app, 'exit') }
    }

    async function open(port: number) {
      const outgoing = request({ port, host: '127.0.0.1', method: 'POST', agent })
      outgoing.write('x')
      const [response] = (await once(outgoing, 'response')) as [IncomingMessage]
      return { outgoing, response }
    }

    it('termina la respuesta empezada, aunque la señal se repita, y sale con 0', async () => {
      const { app, port, exit } = await startApp()
      const { outgoing, response } = await open(port)

      app.kill('SIGTERM')
      await expect
        .poll(() => get(port, '/').catch((error: NodeJS.ErrnoException) => error.code))
        .toBe('ECONNREFUSED')
      app.kill('SIGTERM')
      outgoing.end()

      expect((await response.toArray()).join('')).toBe('uno dos')
      expect(await exit).toEqual([0, null])
    })

    it('no espera a una conexión abierta sin peticiones', async () => {
      const { app, port, exit } = await startApp()
      const { outgoing, response } = await open(port)
      outgoing.end()
      await response.toArray()

      app.kill('SIGTERM')

      const late = new Promise((resolve) => setTimeout(resolve, 3000, 'sigue en marcha').unref())
      expect(await Promise.race([exit, late])).toEqual([0, null])
    })
  })
})
