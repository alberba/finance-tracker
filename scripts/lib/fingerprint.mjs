import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'

/**
 * A key for what a command reads: the repository's files that match `pathspecs` (Git syntax, so
 * `:!docs` leaves a folder out), tracked or new, with their current content, plus `extra`.
 */
export function fingerprint(pathspecs, extra = '') {
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  const hash = createHash('sha256').update(extra)
  for (const file of [...new Set(files.split('\0'))].sort()) {
    // A deleted file stays in the index until it is staged; a link to a folder is not a file.
    if (file && statSync(file, { throwIfNoEntry: false })?.isFile())
      hash.update(`\0${file}\0`).update(readFileSync(file))
  }
  return hash.digest('hex').slice(0, 16)
}
