// @ts-check
/** Content negotiation and the compressible types shared by static and rendered responses. */

/** @typedef {'br' | 'gzip'} Encoding */

/** Extensions precompressed at build time and served with a `.br` / `.gz` sibling. */
export const COMPRESSIBLE_EXTENSIONS = new Set([
  '.css',
  '.html',
  '.js',
  '.json',
  '.map',
  '.md',
  '.mjs',
  '.svg',
  '.txt',
  '.webmanifest',
  '.xml',
])

/** Below this size the encoding headers cost more than they save. */
export const MIN_COMPRESSIBLE_BYTES = 1024

const COMPRESSIBLE_TYPE =
  /^(text\/|application\/(json|javascript|manifest\+json|xml|[\w.+-]+\+json|[\w.+-]+\+xml)|image\/svg\+xml)/i

/** @param {string} contentType */
export function isCompressibleType(contentType) {
  return COMPRESSIBLE_TYPE.test(contentType)
}

/**
 * Picks brotli, then gzip, from an `Accept-Encoding` header, honouring `q=0` and `*`.
 * @param {string | string[] | undefined} header
 * @returns {Encoding | undefined}
 */
export function negotiateEncoding(header) {
  if (!header) return undefined
  /** @type {Map<string, number>} */
  const weights = new Map()
  for (const part of String(header).split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';')
    if (!name) continue
    const q = params.map((param) => param.trim()).find((param) => param.startsWith('q='))
    weights.set(name, q ? Number(q.slice(2)) : 1)
  }
  const weight = (/** @type {string} */ name) => weights.get(name) ?? weights.get('*') ?? 0
  if (weight('br') > 0) return 'br'
  if (weight('gzip') > 0) return 'gzip'
  return undefined
}

/**
 * Adds `Accept-Encoding` to `Vary` without dropping what the app already set.
 * @param {import('node:http').ServerResponse} res
 */
export function varyOnEncoding(res) {
  const current = String(res.getHeader('Vary') ?? '')
  if (current === '*' || /(^|,)\s*accept-encoding\s*(,|$)/i.test(current)) return
  res.setHeader('Vary', current ? `${current}, Accept-Encoding` : 'Accept-Encoding')
}
