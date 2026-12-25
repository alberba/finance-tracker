import { execFileSync, spawnSync } from 'node:child_process'
import { globSync, readFileSync } from 'node:fs'

// `node scripts/test-affected.mjs <base>`: the Vitest files that a change since `base` can break.
// Vitest follows the imports; what they do not show is added here: a test that reads files or runs a
// command always runs, and a change that reaches every test runs the whole suite.
const REACHES_ALL =
  /^(bun\.lock|package\.json|tsconfig.*|vitest\..*|bunfig\.toml|\.node-version|patches\/.*|migrations\/.*|scripts\/test-affected\.mjs)$/
const READS_FILES =
  /node:fs|node:child_process|import\.meta\.glob|\?raw|process\.cwd\(\)|better-sqlite3/

const base = process.argv[2]
if (!base) throw new Error('Uso: node scripts/test-affected.mjs <base>')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\0').filter(Boolean)
const changed = git('diff', '--name-only', '--no-renames', '-z', base)
const removed = git('diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', base)
const all = changed.some((file) => REACHES_ALL.test(file))
const always = globSync('tests/{unit,component,integration}/**/*.test.ts').filter((file) =>
  READS_FILES.test(readFileSync(file, 'utf8')),
)
const files = [...new Set([...changed.filter((file) => !removed.includes(file)), ...always])]
console.log(
  all
    ? 'El cambio llega a todos los tests: suite completa.'
    : `${changed.length} ficheros cambiados; ${always.length} tests leen ficheros y van siempre.`,
)
const { status } = spawnSync(
  'bunx',
  ['vitest', ...(all ? ['run'] : ['related', '--run', ...files]), ...process.argv.slice(3)],
  { stdio: 'inherit' },
)
process.exitCode = status ?? 1
