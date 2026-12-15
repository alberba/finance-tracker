import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { migrateLocalDatabase } from './local-init.mjs'

// Builds the production server and serves it over a disposable SQLite for one
// Playwright invocation (`playwright.shared.ts` passes the configuration).
const storagePath = process.env.E2E_STORAGE_PATH
if (!storagePath) {
  throw new Error('Start this server through a Playwright configuration.')
}
process.on('exit', () => rmSync(storagePath, { recursive: true, force: true }))
const port = process.argv[2]
const output = resolve('.scratch/playwright', `build-${port}`)
const env = {
  ...process.env,
  SQLITE_PATH: resolve(storagePath, 'finance.sqlite'),
  PLAYWRIGHT_BUILD_DIR: output,
  PLAYWRIGHT_VITE_CACHE_DIR: resolve('.scratch/playwright', `vite-${port}`),
  HOST: '127.0.0.1',
  PORT: port,
}
mkdirSync(storagePath, { recursive: true })
const sqlite = new Database(env.SQLITE_PATH)
try {
  migrateLocalDatabase(sqlite)
} finally {
  sqlite.close()
}
const build = spawnSync('bun', ['run', 'build'], { stdio: 'inherit', env })
if (build.status !== 0) process.exit(build.status ?? 1)
// server/node.mjs wraps the standalone entry (precompressed assets, compressed HTML).
const server = spawn(process.execPath, [resolve('server/node.mjs'), output], {
  stdio: 'inherit',
  env,
})
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.kill(signal))
server.on('exit', (code) => {
  process.exitCode = code ?? 1
})
