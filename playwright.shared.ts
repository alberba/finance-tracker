import type { PlaywrightTestConfig } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseEnv } from 'node:util'
import { browserConnectionOptions } from './playwright.browser'

type PlaywrightRuntimeOptions = {
  port: number
  htmlOutputFolder: string
  blobOutputDir: string
  tag: string
  env?: Record<string, string>
}

const isCI = Boolean(process.env.CI)

/**
 * A click waits for what it clicks to stop moving: with the animations it was 300 ms each, almost half
 * of the suite. Browser regression runs with them (`E2E_MOTION=full`).
 */
export const contextOptions =
  process.env.E2E_MOTION === 'full' ? {} : ({ reducedMotion: 'reduce' } as const)

const runId = (process.env.PLAYWRIGHT_RUN_ID ??= randomBytes(8).toString('hex'))

// Each worktree gets its own port so parallel worktrees never collide on 4321.
// The offset is even, so configs whose base ports differ by one stay apart.
function worktreeOffset(): number {
  let hash = 0
  for (const char of process.cwd()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  return 2 * (hash % 250)
}

/**
 * The E2E server's configuration: the test auth shim, fresh secrets and the
 * public settings production also sets. Of the developer's `.dev.vars` only the
 * market key travels; the rest of it is never read or rewritten.
 */
function serverEnv(baseURL: string): Record<string, string> {
  const devVars = existsSync('.dev.vars') ? parseEnv(readFileSync('.dev.vars', 'utf8')) : {}
  return {
    ...(devVars.COINGECKO_API_KEY ? { COINGECKO_API_KEY: devVars.COINGECKO_API_KEY } : {}),
    TEST_AUTH_ENABLED: 'true',
    BETTER_AUTH_URL: baseURL,
    BETTER_AUTH_SECRET: (process.env.PLAYWRIGHT_AUTH_SECRET ??= randomBytes(32).toString('hex')),
    DATA_ENCRYPTION_KEY: (process.env.PLAYWRIGHT_DATA_KEY ??= randomBytes(32).toString('base64')),
    GITHUB_OWNER: 'alberba',
    GITHUB_REPO: 'finance-tracker',
    MARKET_DATA_PROVIDER: 'yahoo',
    MARKET_QUOTE_STALE_MINUTES: '15',
    MARKET_QUOTE_CACHE_SECONDS: '300',
  }
}

export function createPlaywrightRuntime({
  port,
  htmlOutputFolder,
  blobOutputDir,
  tag,
  env,
}: PlaywrightRuntimeOptions): PlaywrightTestConfig {
  const serverPort = isCI ? port : port + worktreeOffset()
  const localBaseURL = `http://127.0.0.1:${serverPort}`
  const externalBaseURL = process.env.PLAYWRIGHT_BASE_URL
  const baseURL = externalBaseURL ?? localBaseURL
  // SQLite is disposable per invocation; Linux tmpfs avoids fsync for every fixture row.
  const storagePath = resolve(
    process.env.PLAYWRIGHT_STORAGE_DIR ??
      (process.platform === 'linux' && existsSync('/dev/shm') ? '/dev/shm' : tmpdir()),
    `finance-e2e-${runId}-${port}`,
  )
  const serverCommand = `node scripts/e2e-server.mjs ${serverPort}`

  return {
    tag,
    testDir: './tests/e2e',
    outputDir: `test-results-${port}`,
    fullyParallel: false,
    globalSetup: './scripts/check-installed-dependencies.mjs',
    forbidOnly: isCI,
    failOnFlakyTests: isCI,
    retries: isCI ? 1 : 0,
    // Each worker is a Chromium of its own. Four finish the functional suite in 108 s instead of
    // 150 s, but take 3 GB instead of 2: on a free machine, pass `--workers=4`.
    workers: 2,
    maxFailures: isCI ? 10 : 1,
    reporter: isCI
      ? [['dot'], ['blob', { outputDir: blobOutputDir }]]
      : [['list'], ['html', { open: 'never', outputFolder: htmlOutputFolder }]],
    use: {
      connectOptions: browserConnectionOptions,
      baseURL,
      locale: 'en-US',
      timezoneId: 'UTC',
      contextOptions,
      extraHTTPHeaders: {
        'X-Test-User-Email': 'developer@e2e.test',
      },
      // Recording every passing test costs a third of the CPU: CI records the retry of a failure;
      // locally, rerun the failing spec with `--trace on`.
      trace: isCI ? 'on-first-retry' : 'off',
      screenshot: 'only-on-failure',
      video: {
        mode: 'on-first-retry',
        fps: 30,
        show: {
          actions: {
            cursor: 'pointer',
            style: {
              highlight: 'outline: 2px solid oklch(0.65 0.2 250)',
              title: 'font-size: 16px',
            },
          },
        },
      },
    },
    webServer: externalBaseURL
      ? undefined
      : {
          command: serverCommand,
          url: `${localBaseURL}/login`,
          reuseExistingServer: false,
          timeout: 120_000,
          gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
          env: {
            ...serverEnv(localBaseURL),
            ...env,
            E2E_STORAGE_PATH: storagePath,
          },
        },
  }
}
