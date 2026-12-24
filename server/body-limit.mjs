// @ts-check
/**
 * Caps the request body before the app reads it: several routes parse JSON whole, and
 * `/api/auth/*` and `/api/recover-access` do it for anyone, without a session.
 */

const MB = 1024 * 1024
const DEFAULT_LIMIT = MB

/** Routes that take more, all behind a session. Three 2 MB images are 8 MB of base64. */
const LARGER_LIMITS = /** @type {const} */ ([
  // A 10,000-movement backup with 16 years of closes is 11 MB.
  ['/api/data/import', 64 * MB],
  ['/api/issues/report', 16 * MB],
  ['/api/reports/', 16 * MB],
])

/**
 * Resolves `..` like Astro does before routing; otherwise an open route could borrow a larger limit.
 * @param {string | undefined} url
 */
function bodyLimitFor(url = '') {
  const pathname = URL.parse(`http://localhost${url}`)?.pathname ?? ''
  return LARGER_LIMITS.find(([path]) => pathname.startsWith(path))?.[1] ?? DEFAULT_LIMIT
}

/** @param {import('node:http').IncomingMessage} req @param {number} limit */
async function* cappedBody(req, limit) {
  let received = 0
  for await (const chunk of req) {
    received += chunk.length
    if (received > limit) throw new Error(`Request body over ${limit} bytes`)
    yield chunk
  }
}

/**
 * Answers 413 and returns `true` when the declared size is over the route's limit. A chunked body
 * declares none: Astro reads it through `req.body`, which stops at the limit.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function rejectOversizedBody(req, res) {
  const limit = bodyLimitFor(req.url)
  if (Number(req.headers['content-length'] ?? 0) > limit) {
    res.writeHead(413, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(
      JSON.stringify({
        error: `El archivo o los datos enviados superan el máximo de ${limit / MB} MB.`,
      }),
    )
    return true
  }
  if (req.headers['transfer-encoding']) Object.assign(req, { body: cappedBody(req, limit) })
  return false
}
