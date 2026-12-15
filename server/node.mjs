// @ts-check
/**
 * Production entrypoint for the Node build: `node server/node.mjs [dist]`.
 *
 * Starts the `@astrojs/node` standalone server (same host, port, TLS and logs) and puts
 * `createRequestListener` in front of its handler: precompressed client files with their cache
 * policy, compressed rendered responses and module preloads in the HTML.
 */
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequestListener } from './request-listener.mjs'

const dist = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)))
process.env.ASTRO_NODE_AUTOSTART = 'disabled'
const entry = await import(pathToFileURL(resolve(dist, 'server/entry.mjs')).href)

const { server, done } = entry.startServer()
const httpServer = server.server
const [astro] = httpServer.listeners('request')
httpServer.removeAllListeners('request')
httpServer.on('request', createRequestListener({ clientDir: resolve(dist, 'client'), app: astro }))

done.catch((/** @type {unknown} */ error) => {
  console.error(error)
  process.exit(1)
})
