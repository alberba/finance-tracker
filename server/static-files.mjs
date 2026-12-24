// @ts-check
/**
 * Serves the build's client files from an index taken at startup: the precompressed variant the
 * browser accepts, a validator per variant and a cache policy per kind of file.
 */
import { createReadStream, readdirSync, statSync } from 'node:fs'
import { extname, join, relative, sep } from 'node:path'
import { COMPRESSIBLE_EXTENSIONS, negotiateEncoding, varyOnEncoding } from './encoding.mjs'

/** @typedef {import('./encoding.mjs').Encoding} Encoding */
/** @typedef {{ path: string, size: number, etag: string }} Variant */
/**
 * @typedef {object} StaticFile
 * @property {string} type
 * @property {string} cacheControl
 * @property {Date} lastModified
 * @property {boolean} compressible
 * @property {Variant} identity
 * @property {Partial<Record<Encoding, Variant>>} encoded
 */

const CONTENT_TYPES = /** @type {Record<string, string>} */ ({
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
})

const IMMUTABLE = 'public, max-age=31536000, immutable'
// Unhashed public files (fonts, icons, manifest): a day fresh, then served while revalidating.
const PUBLIC_FILE = 'public, max-age=86400, stale-while-revalidate=604800'
// The service worker and the build's file list must be revalidated on every check or an update
// never reaches the clients.
const REVALIDATE = 'no-cache'

/** @param {string} pathname */
export function cacheControlFor(pathname) {
  if (pathname.startsWith('/_astro/')) return IMMUTABLE
  if (pathname === '/sw.js' || pathname === '/build-files.json') return REVALIDATE
  return PUBLIC_FILE
}

/** @param {import('node:fs').Stats} stats @param {string} suffix */
function etagFor(stats, suffix) {
  return `"${stats.size.toString(16)}-${Math.trunc(stats.mtimeMs).toString(16)}${suffix}"`
}

/** @param {string} path @param {string} suffix @returns {Variant | undefined} */
function variantAt(path, suffix) {
  try {
    const stats = statSync(path)
    return stats.isFile() ? { path, size: stats.size, etag: etagFor(stats, suffix) } : undefined
  } catch {
    return undefined
  }
}

/** @param {string} dir @returns {Generator<string>} */
function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else if (entry.isFile()) yield path
  }
}

/**
 * Indexes the servable files of `clientDir` by URL pathname. Compressed siblings are variants
 * of their source file, not files of their own.
 * @param {string} clientDir
 * @returns {Map<string, StaticFile>}
 */
export function indexStaticFiles(clientDir) {
  /** @type {Map<string, StaticFile>} */
  const files = new Map()
  for (const path of walk(clientDir)) {
    const extension = extname(path)
    const type = CONTENT_TYPES[extension]
    if (!type) continue
    const pathname = `/${relative(clientDir, path).split(sep).join('/')}`
    if (pathname.split('/').some((segment) => segment.startsWith('.'))) continue
    const stats = statSync(path)
    const compressible = COMPRESSIBLE_EXTENSIONS.has(extension)
    /** @type {Partial<Record<Encoding, Variant>>} */
    const encoded = {}
    if (compressible) {
      const br = variantAt(`${path}.br`, '-br')
      const gzip = variantAt(`${path}.gz`, '-gz')
      if (br) encoded.br = br
      if (gzip) encoded.gzip = gzip
    }
    files.set(pathname, {
      type,
      cacheControl: cacheControlFor(pathname),
      lastModified: stats.mtime,
      compressible,
      identity: { path, size: stats.size, etag: etagFor(stats, '') },
      encoded,
    })
  }
  return files
}

/** @param {string | undefined} url */
function pathnameOf(url) {
  const raw = (url ?? '/').split(/[?#]/, 1)[0]
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** @param {string | undefined} header @param {string} etag */
function matchesEtag(header, etag) {
  if (!header) return false
  return header
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .some((tag) => tag === etag || tag === '*')
}

/**
 * Answers `req` from the index when it names a client file. Returns `false` so the caller can
 * hand anything else to the app.
 * @param {Map<string, StaticFile>} files
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function serveStaticFile(files, req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  const file = files.get(pathnameOf(req.url))
  if (!file) return false

  const encoding = file.compressible ? negotiateEncoding(req.headers['accept-encoding']) : undefined
  const variant = (encoding && file.encoded[encoding]) || file.identity
  if (file.compressible) varyOnEncoding(res)
  if (variant !== file.identity && encoding) res.setHeader('Content-Encoding', encoding)
  res.setHeader('Cache-Control', file.cacheControl)
  res.setHeader('ETag', variant.etag)
  res.setHeader('Last-Modified', file.lastModified.toUTCString())

  if (matchesEtag(req.headers['if-none-match'], variant.etag)) {
    res.removeHeader('Content-Encoding')
    res.statusCode = 304
    res.end()
    return true
  }

  res.setHeader('Content-Type', file.type)
  res.setHeader('Content-Length', variant.size)
  res.statusCode = 200
  if (req.method === 'HEAD') {
    res.end()
    return true
  }
  const stream = createReadStream(variant.path)
  stream.on('error', () => res.destroy())
  stream.pipe(res)
  return true
}
