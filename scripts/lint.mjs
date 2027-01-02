import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { fingerprint } from './lib/fingerprint.mjs'
import { typedLintFiles } from './lib/typed-lint-files.mjs'

// `bun run lint`: ESLint over the whole repository, keeping the result of each unchanged file (30 s
// the first time, 2 s after), in CI too. The result of a file depends only on its content, except in
// the few that a rule reads with types: those are linted in their own process whenever any TypeScript
// file of `src` changes. ESLint does not see a change in our own rules or in the lists they read, so
// those start an empty cache.
const CACHE = '.scratch/cache/eslint'
const args = process.argv.slice(2)
const key = fingerprint([
  'eslint.config.ts',
  'scripts/lib/eslint-*',
  'scripts/lib/typed-lint-files.mjs',
  'src/domain/model.ts',
  'src/domain/transactions/movement-types.ts',
  'src/neon/styles/neon.css',
  'tsconfig.json',
  'bun.lock',
])
const location = `${CACHE}/${key}`
if (!existsSync(location)) rmSync(CACHE, { recursive: true, force: true })

const typed = typedLintFiles()
const eslint = (options, env = {}) =>
  new Promise((done) => {
    const child = spawn('bunx', ['eslint', ...options, ...args], {
      stdio: 'inherit',
      env: { ...process.env, ...env },
    })
    child.on('error', () => done(1))
    child.on('close', (code) => done(code ?? 1))
  })
const typedPassed = `${location}-typed-${fingerprint(['src/*.ts'])}`
const lintTyped = typed.length > 0 && (args.length > 0 || !existsSync(typedPassed))
const statuses = await Promise.all([
  eslint([
    '.',
    ...typed.flatMap((file) => ['--ignore-pattern', file]),
    ...['--cache', '--cache-strategy', 'content', '--cache-location', `${location}/`],
  ]),
  lintTyped ? eslint(typed, { LINT_TYPED_ONLY: '1' }) : 0,
])
if (lintTyped && statuses[1] === 0) {
  mkdirSync(CACHE, { recursive: true })
  writeFileSync(typedPassed, '')
}
process.exitCode = Math.max(...statuses)
