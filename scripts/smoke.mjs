import { mkdirSync, readFileSync } from 'node:fs'
import { step } from './gate.mjs'

// The `@smoke` cases of the three browser configurations, at once: they share the build and each one
// has its own server and database. `playwright.config.ts` ignores the sync specs, so they go apart.
const suite = (name, script) => [
  `smoke-${name}`,
  'bun',
  ['run', script, '--grep', '@smoke', '--reporter=dot,html', `--output=test-results/${name}`],
  { PLAYWRIGHT_HTML_OUTPUT_DIR: `playwright-report-smoke-${name}` },
]
mkdirSync('.scratch/gate', { recursive: true })
const results = await Promise.all(
  [suite('app', 'test:e2e'), suite('auth', 'test:e2e:auth'), suite('sync', 'test:e2e:sync')].map(
    step,
  ),
)
for (const { log, ok } of results) if (!ok) console.log(readFileSync(log, 'utf8'))
process.exitCode = results.every(({ ok }) => ok) ? 0 : 1
