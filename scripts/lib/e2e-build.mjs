import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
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

/** The process that holds the lock; 0 if it was just freed or is still being written. */
function lockOwner(lock) {
  try {
    return Number(readFileSync(lock, 'utf8'))
  } catch {
    return 0
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Suites started together need the same build: the first one makes it and the rest wait for it. A
 * lock whose process is gone is taken over. Returns what frees the lock.
 */
function waitForTurn(lock, output) {
  mkdirSync(BUILDS, { recursive: true })
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' })
      return () => rmSync(lock, { force: true })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    if (existsSync(output)) return undefined
    const owner = lockOwner(lock)
    if (owner && !isRunning(owner)) rmSync(lock, { force: true })
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
}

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
  const release = existsSync(output) ? undefined : waitForTurn(`${output}.lock`, output)
  if (existsSync(output)) {
    console.log(`E2E build reused: ${output}`)
    utimesSync(output, new Date(), new Date())
    release?.()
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
    release?.()
    process.exit(build.status ?? 1)
  }
  if (existsSync(output)) rmSync(partial, { recursive: true, force: true })
  else renameSync(partial, output)
  release?.()
  return output
}
