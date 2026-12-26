// @ts-check
/**
 * Production entrypoint for the Node build: `node server/node.mjs [dist]`.
 *
 * Starts the `@astrojs/node` standalone server (same host, port, TLS and logs) and puts
 * `createRequestListener` in front of its handler: protection headers, body limits, precompressed
 * client files with their cache policy and compressed rendered responses.
 *
 * On SIGTERM or SIGINT it stops accepting connections, finishes the responses in progress and exits
 * with code 0, after 5 seconds at most. As PID 1 of the container, without a handler Linux drops the
 * signal and Docker has to kill the process.
 */
import { Server } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequestListener } from './request-listener.mjs'

const dist = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)))
process.env.ASTRO_NODE_AUTOSTART = 'disabled'
const entry = await import(pathToFileURL(resolve(dist, 'server/entry.mjs')).href)

const { server, done } = entry.startServer()
const httpServer = server.server
/** @type {Set<import('node:http').ServerResponse>} */
const inProgress = new Set()
let stopping = false

const [astro] = httpServer.listeners('request')
httpServer.removeAllListeners('request')
httpServer.on(
  'request',
  (/** @type {unknown} */ _req, /** @type {import('node:http').ServerResponse} */ res) => {
    inProgress.add(res)
    if (stopping) res.setHeader('Connection', 'close')
    res.on('close', () => {
      inProgress.delete(res)
      exitWhenAnswered()
    })
  },
)
httpServer.on(
  'request',
  createRequestListener({
    clientDir: resolve(dist, 'client'),
    app: astro,
    publicUrl: process.env.BETTER_AUTH_URL,
  }),
)

done.catch((/** @type {unknown} */ error) => {
  console.error(error)
  process.exit(1)
})

/** Half a second later: with the process goes the container's network, and what it had yet to send. */
function exitWhenAnswered() {
  if (!stopping || inProgress.size > 0) return
  setTimeout(() => {
    if (inProgress.size === 0) process.exit(0)
  }, 500)
}

function stop() {
  if (stopping) return
  stopping = true
  // Not `httpServer.close()`: it also destroys connections still sending a finished response.
  Server.prototype.close.call(httpServer)
  for (const res of inProgress) if (!res.headersSent) res.setHeader('Connection', 'close')
  setTimeout(() => process.exit(0), 5000)
  exitWhenAnswered()
}
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop)
