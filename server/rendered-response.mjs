// @ts-check
/**
 * Compresses what the app renders (HTML and JSON). Rendered responses are small and the app does
 * not stream long-lived bodies, so the body is buffered and sent with its `Content-Length`.
 */
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import {
  isCompressibleType,
  MIN_COMPRESSIBLE_BYTES,
  negotiateEncoding,
  varyOnEncoding,
} from './encoding.mjs'

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

// Per request, so speed over ratio: brotli 5 is close to gzip's speed and still smaller.
/** @param {import('./encoding.mjs').Encoding} encoding @param {Buffer} body */
function compress(encoding, body) {
  return encoding === 'br'
    ? brotli(body, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: 5,
          [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
        },
      })
    : gzipAsync(body, { level: 6 })
}

/** @param {unknown} chunk @param {unknown} encoding */
function toBuffer(chunk, encoding) {
  if (typeof chunk === 'string') {
    const charset = typeof encoding === 'string' ? /** @type {BufferEncoding} */ (encoding) : 'utf8'
    return Buffer.from(chunk, charset)
  }
  return Buffer.from(/** @type {Uint8Array} */ (chunk))
}

/** @param {unknown[]} args @returns {(() => void) | undefined} */
function callbackOf(args) {
  return /** @type {(() => void) | undefined} */ (args.find((arg) => typeof arg === 'function'))
}

/**
 * Wraps `res` so the body the app writes leaves compressed. Responses that are already encoded,
 * not compressible, bodiless, marked `no-transform` or to `HEAD` pass through untouched.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function compressRenderedResponse(req, res) {
  const encoding = negotiateEncoding(req.headers['accept-encoding'])
  if (req.method === 'HEAD' || !encoding) return
  /** @type {any} */
  const original = { writeHead: res.writeHead, write: res.write, end: res.end }
  /** @type {any} */
  const wrapped = res
  /** @type {'pass' | 'buffer' | undefined} */
  let mode
  /** @type {Buffer[]} */
  const chunks = []

  const restore = () => {
    res.writeHead = original.writeHead
    res.write = original.write
    res.end = original.end
  }

  const decide = () => {
    if (mode) return mode
    const type = String(res.getHeader('Content-Type') ?? '')
    const bodiless = res.statusCode === 204 || res.statusCode === 304 || res.statusCode < 200
    const encoded = Boolean(res.getHeader('Content-Encoding'))
    const noTransform = /\bno-transform\b/i.test(String(res.getHeader('Cache-Control') ?? ''))
    mode = !bodiless && !encoded && !noTransform && isCompressibleType(type) ? 'buffer' : 'pass'
    if (mode === 'pass') restore()
    return mode
  }

  /** @param {number} statusCode @param {...unknown} rest */
  wrapped.writeHead = (statusCode, ...rest) => {
    const head = rest.find((arg) => typeof arg === 'object' && arg !== null)
    res.statusCode = statusCode
    if (typeof rest[0] === 'string') res.statusMessage = rest[0]
    // Astro passes a plain object; the raw array form is left to Node untouched.
    if (Array.isArray(head)) mode = 'pass'
    else if (head) {
      for (const [name, value] of Object.entries(head)) {
        if (value !== undefined) res.setHeader(name, value)
      }
    }
    if (decide() === 'pass') return original.writeHead.call(res, statusCode, ...rest)
    return res
  }

  /** @param {unknown} chunk @param {...unknown} rest */
  wrapped.write = (chunk, ...rest) => {
    if (decide() === 'pass') return original.write.call(res, chunk, ...rest)
    chunks.push(toBuffer(chunk, rest[0]))
    const done = callbackOf(rest)
    if (done) process.nextTick(done)
    return true
  }

  /** @param {...unknown} args */
  wrapped.end = (...args) => {
    if (decide() === 'pass') return original.end.call(res, ...args)
    restore()
    const [chunk, chunkEncoding] = args
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      chunks.push(toBuffer(chunk, chunkEncoding))
    }
    finish(Buffer.concat(chunks)).then(
      (body) => {
        res.setHeader('Content-Length', body.length)
        res.end(body, callbackOf(args))
      },
      () => res.destroy(),
    )
    return res
  }

  /** @param {Buffer} body */
  async function finish(body) {
    varyOnEncoding(res)
    if (body.length < MIN_COMPRESSIBLE_BYTES || !encoding) return body
    const compressed = await compress(encoding, body)
    res.setHeader('Content-Encoding', encoding)
    return compressed
  }
}
