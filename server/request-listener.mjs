// @ts-check
/** The production request pipeline in front of Astro: client files first, then the app. */
import { rejectOversizedBody } from './body-limit.mjs'
import { compressRenderedResponse } from './rendered-response.mjs'
import { securityHeaders } from './security-headers.mjs'
import { indexStaticFiles, serveStaticFile } from './static-files.mjs'

/** @typedef {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void} Listener */

/**
 * @param {{ clientDir: string, app: Listener, publicUrl?: string }} options `app` renders
 * everything that is not a client file (Astro's own listener); `publicUrl` is where people open it.
 * @returns {Listener}
 */
export function createRequestListener({ clientDir, app, publicUrl }) {
  const files = indexStaticFiles(clientDir)
  const headers = securityHeaders(publicUrl)
  return (req, res) => {
    res.setHeaders(headers)
    if (serveStaticFile(files, req, res)) return
    if (rejectOversizedBody(req, res)) return
    compressRenderedResponse(req, res)
    app(req, res)
  }
}
