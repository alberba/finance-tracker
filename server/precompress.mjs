// @ts-check
/** Build step: writes `.br` and `.gz` siblings so the server never compresses a static file per request. */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import { COMPRESSIBLE_EXTENSIONS, MIN_COMPRESSIBLE_BYTES } from './encoding.mjs'

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

/** @param {string} dir @returns {AsyncGenerator<string>} */
async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(path)
    else if (entry.isFile()) yield path
  }
}

/**
 * Compresses every compressible file of `dir` at maximum level, or at the quickest one with `fast`
 * (a build that only tests will read). A variant is kept only when it saves at least a tenth of the
 * original.
 * @param {string} dir
 * @param {{ fast?: boolean }} [options]
 * @returns {Promise<{ files: number, bytes: number, brotliBytes: number }>}
 */
export async function precompressDirectory(dir, { fast = false } = {}) {
  const brotliQuality = fast ? constants.BROTLI_MIN_QUALITY : constants.BROTLI_MAX_QUALITY
  const gzipLevel = fast ? constants.Z_BEST_SPEED : constants.Z_BEST_COMPRESSION
  const summary = { files: 0, bytes: 0, brotliBytes: 0 }
  const jobs = []
  for await (const path of walk(dir)) {
    if (!COMPRESSIBLE_EXTENSIONS.has(extname(path))) continue
    jobs.push(
      (async () => {
        const source = await readFile(path)
        if (source.length < MIN_COMPRESSIBLE_BYTES) return
        const [br, gz] = await Promise.all([
          brotli(source, {
            params: {
              [constants.BROTLI_PARAM_QUALITY]: brotliQuality,
              [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
            },
          }),
          gzipAsync(source, { level: gzipLevel }),
        ])
        const worthIt = (/** @type {Buffer} */ variant) => variant.length <= source.length * 0.9
        if (worthIt(br)) await writeFile(`${path}.br`, br)
        if (worthIt(gz)) await writeFile(`${path}.gz`, gz)
        summary.files += 1
        summary.bytes += source.length
        summary.brotliBytes += worthIt(br) ? br.length : source.length
      })(),
    )
  }
  await Promise.all(jobs)
  return summary
}
