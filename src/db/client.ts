/**
 * The server's database: one SQLite connection per process, at `SQLITE_PATH`.
 *
 * Repositories are the *only* code allowed to call this factory and touch the
 * database directly — API routes must go through a repository, never call
 * `getDb`/`drizzle` themselves. Migrations are applied before the server
 * starts (`scripts/local-init.mjs`).
 */

import Database from 'better-sqlite3'
import { getRuntimeEnv } from '../lib/server/runtime-env'
import { createDb, type Db } from './sqlite'

export type { Db }

let db: Db | undefined

/**
 * Opens the connection on first use and reuses it for every request. A `Db`
 * injected through `locals.runtimeEnv` (the Vitest-only seam in
 * `runtime-env.ts`) wins, so route tests run against a real database.
 */
export function getDb(locals?: App.Locals): Db {
  const injected = getRuntimeEnv(locals).db as Db | undefined
  if (injected) return injected
  if (!db) {
    const sqlite = new Database(process.env.SQLITE_PATH ?? '.data/finance.sqlite')
    sqlite.pragma('foreign_keys = ON')
    sqlite.pragma('journal_mode = WAL')
    sqlite.pragma('busy_timeout = 5000')
    // A long read (the daily backup) makes the WAL grow; without a limit the file never shrinks back.
    sqlite.pragma('journal_size_limit = 16777216')
    db = createDb(sqlite)
  }
  return db
}
