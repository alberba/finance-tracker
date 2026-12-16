import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs'
import { resolve } from 'node:path'
import { fingerprint } from './fingerprint.mjs'

const BUILDS = resolve('.scratch/playwright')
const UNUSED_AFTER_MS = 24 * 60 * 60 * 1000

/** Nothing here reaches the build; whatever else changes makes a new one. */
const NOT_BUILT = [
  'tests',
  'docs',
  '.github',
  '.claude',
  '.agents',
  '*.md',
  'playwright*',
  'vitest*',
]

/**
 * The production build the browser suites serve, made once per state of the sources: running
 * another spec or suite without touching the app starts from the same folder.
 */
export function e2eBuild(env, { name = 'app', inputs = [] } = {}) {
  const publicEnv = Object.entries(env)
    .filter(([key]) => key.startsWith('PUBLIC_') || key.startsWith('AUTH_'))
    .filter(([key]) => key !== 'AUTH_TEST_STATE_PATH')
    .sort()
  const testInputs = inputs.length ? fingerprint(inputs) : ''
  const key = fingerprint(
    ['.', ...NOT_BUILT.map((path) => `:!${path}`)],
    JSON.stringify([publicEnv, testInputs]),
  )
  const output = resolve(BUILDS, `build-${name}-${key}`)
  if (existsSync(output)) {
    console.log(`E2E build reused: ${output}`)
    utimesSync(output, new Date(), new Date())
    return output
  }
  for (const entry of existsSync(BUILDS) ? readdirSync(BUILDS) : []) {
    const path = resolve(BUILDS, entry)
    if (entry.startsWith('build-') && Date.now() - statSync(path).mtimeMs > UNUSED_AFTER_MS) {
      rmSync(path, { recursive: true, force: true })
    }
  }
  // Built aside and renamed: a cancelled build never looks finished, and two runs never mix.
  const partial = resolve(BUILDS, `partial-${process.pid}`)
  const build = spawnSync('bun', ['run', 'build'], {
    stdio: 'inherit',
    env: {
      ...env,
      PLAYWRIGHT_BUILD_DIR: partial,
      PLAYWRIGHT_VITE_CACHE_DIR: resolve(BUILDS, `vite-${name}`),
    },
  })
  if (build.status !== 0) {
    rmSync(partial, { recursive: true, force: true })
    process.exit(build.status ?? 1)
  }
  if (existsSync(output)) rmSync(partial, { recursive: true, force: true })
  else renameSync(partial, output)
  return output
}
