import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { fingerprint } from './lib/fingerprint.mjs'

// `bun run lint`: ESLint over the whole repository, keeping the result of each unchanged file (33 s
// and 1.5 GB the first time, 2 s after). ESLint does not see a change in our own rules or in the
// types one of them reads, so those start an empty cache. CI never uses it: a file can also depend on a
// type declared elsewhere, and that is where it is caught.
const CACHE = '.scratch/cache/eslint'
const args = process.argv.slice(2)
if (!process.env.CI) {
  const key = fingerprint([
    'eslint.config.ts',
    'scripts/lib/eslint-*',
    'src/scripts/types.ts',
    'src/domain/transactions/movement-types.ts',
    'tsconfig.json',
    'bun.lock',
  ])
  const location = `${CACHE}/${key}`
  if (!existsSync(location)) rmSync(CACHE, { recursive: true, force: true })
  args.push('--cache', '--cache-strategy', 'content', '--cache-location', location)
}
const { status } = spawnSync('bunx', ['eslint', '.', ...args], { stdio: 'inherit' })
process.exitCode = status ?? 1
