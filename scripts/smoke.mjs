import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { e2eBuild } from './lib/e2e-build.mjs'

const suite = (name, script) => [
  `smoke-${name}`,
  'bun',
  ['run', script, '--grep', '@smoke', '--reporter=dot,html', `--output=test-results/${name}`],
  { PLAYWRIGHT_HTML_OUTPUT_DIR: `playwright-report-smoke-${name}` },
]

/** The production build that the suites share (`node scripts/smoke.mjs`). */
export const BUILD = ['build', 'node', ['scripts/smoke.mjs']]

/**
 * The `@smoke` cases of the three browser configurations. Each has its own server and database, so
 * they run at once. `playwright.config.ts` ignores the sync specs, so they go apart.
 */
export const SUITES = [
  suite('app', 'test:e2e'),
  suite('auth', 'test:e2e:auth'),
  suite('sync', 'test:e2e:sync'),
]

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  e2eBuild(process.env)
}
