/**
 * Opens a persistent local SQLite database with the schema available to
 * the repair tooling.
 */

import Database from 'better-sqlite3'
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createDb, type Db } from '../../src/db/sqlite'

const MIGRATIONS_DIR = resolve(process.cwd(), 'migrations')

function readMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8'))
}

/** Mirrors `tests/integration/server/setup.ts`'s statement splitting. */
function splitStatements(sql: string): string[] {
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

export type LocalDb = Db

export interface LocalDatabase {
  db: LocalDb
  sqlite: Database.Database
  close: () => void
}

/** Opens a persistent local SQLite file, applying migrations when new. */
export function openLocalDb(path: string): LocalDatabase {
  const isNew = !existsSync(path)
  mkdirSync(dirname(path), { recursive: true })
  const sqlite = new Database(path)
  sqlite.pragma('foreign_keys = ON')
  if (isNew) {
    for (const migration of readMigrationFiles()) {
      for (const statement of splitStatements(migration)) {
        sqlite.exec(statement)
      }
    }
  }
  const db = createDb(sqlite)
  return { db, sqlite, close: () => sqlite.close() }
}
