import { spawn } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import Database from 'better-sqlite3'
import { e2eBuild } from './lib/e2e-build.mjs'
import { migrateLocalDatabase } from './local-init.mjs'

// Serves the production build (`e2eBuild`) over a disposable SQLite for one Playwright
// invocation (`playwright.shared.ts` passes the configuration).
const storagePath = process.env.E2E_STORAGE_PATH
if (!storagePath) {
  throw new Error('Start this server through a Playwright configuration.')
}
process.on('exit', () => rmSync(storagePath, { recursive: true, force: true }))
const port = process.argv[2]
const env = {
  ...process.env,
  SQLITE_PATH: resolve(storagePath, 'finance.sqlite'),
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
const output = e2eBuild(env)
// server/node.mjs wraps the standalone entry (precompressed assets, compressed HTML).
const server = spawn(process.execPath, [resolve('server/node.mjs'), output], {
  stdio: 'inherit',
  env,
})
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.kill(signal))
server.on('exit', (code) => {
  process.exitCode = code ?? 1
})
