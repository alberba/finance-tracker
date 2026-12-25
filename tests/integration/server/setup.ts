/**
 * Real-database test tier.
 *
 * Applies the real `migrations/*.sql` files to a fresh in-memory SQLite
 * database (`better-sqlite3`) and opens it with the same driver and Drizzle
 * schema as the server (`src/db/sqlite.ts#createDb`), so repository and
 * API-route tests exercise the production queue and transactions. Build
 * fixtures on top of `createTestDb()` rather than hand-rolling SQL.
 */

import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { createDb, type Db } from '../../../src/db/sqlite'

const MIGRATIONS_DIR = resolve(process.cwd(), 'migrations')

/** Reads every `NNNN_*.sql` file in `migrations/`, in order. */
function readMigrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8'))
}

/**
 * drizzle-kit separates statements within a migration file with this
 * marker; `tests/unit/schema.test.ts` splits on it too.
 */
function splitStatements(sql: string): string[] {
  return sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

let migrated: Buffer | undefined

/**
 * The migrated, empty database. Every test wants the same one, so a worker applies the migrations
 * once and each test opens its own copy of the bytes.
 */
function migratedDatabase(): Buffer {
  if (migrated) return migrated
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  for (const migration of readMigrationFiles()) {
    for (const statement of splitStatements(migration)) {
      sqlite.exec(statement)
    }
  }
  migrated = sqlite.serialize()
  sqlite.close()
  return migrated
}

export type TestDb = Db

export interface TestDatabase {
  /** Drizzle client, the same driver as production's `getDb()`. */
  db: TestDb
  /** Underlying better-sqlite3 handle, for raw `PRAGMA`/inspection needs. */
  sqlite: Database.Database
  /** Closes the underlying connection; call in `afterEach`/`afterAll`. */
  close: () => void
}

/** A statement the test database executed, with the values bound to it. */
export interface ExecutedStatement {
  sql: string
  params: unknown[]
}

/**
 * Records the statements a test database executes, so a test can assert on
 * how many queries reach a table and which ids they carry at the persistence
 * boundary, without spying on repository helpers. Pass `onStatement` to
 * `createTestDb`; call `clear()` after seeding to observe only the code under
 * test.
 */
export function createStatementRecorder() {
  let statements: ExecutedStatement[] = []
  return {
    onStatement: (statement: ExecutedStatement) => {
      statements.push(statement)
    },
    clear: () => {
      statements = []
    },
    /** How many statements ran since the last `clear()`. */
    count: () => statements.length,
    /** The SELECT statements that read `table` since the last `clear()`. */
    selectsFrom: (table: string): ExecutedStatement[] =>
      statements.filter(
        ({ sql }) =>
          /^\s*select\b/i.test(sql) &&
          new RegExp(`\\bfrom\\s+["\`]?${table}["\`]?(\\s|$)`, 'i').test(sql),
      ),
  }
}

/**
 * Spins up a fresh in-memory SQLite database with `migrations/*.sql`
 * applied and foreign-key enforcement turned on (SQLite defaults it off), ready
 * for repository/API-route tests.
 */
export function createTestDb(
  options: { onStatement?: (statement: ExecutedStatement) => void } = {},
): TestDatabase {
  const sqlite = new Database(migratedDatabase())
  const { onStatement } = options
  if (onStatement) {
    // Observes every execution of a prepared statement (what Drizzle uses)
    // together with its bound values; the real statement still runs.
    const prepare = sqlite.prepare.bind(sqlite) as (source: string) => Database.Statement
    ;(sqlite as { prepare: unknown }).prepare = (source: string) => {
      const statement = prepare(source)
      for (const method of ['run', 'all', 'get', 'iterate'] as const) {
        const execute = (statement[method] as (...args: unknown[]) => unknown).bind(statement)
        ;(statement as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
          onStatement({ sql: source, params: args.flat(Infinity) })
          return execute(...args)
        }
      }
      return statement
    }
  }
  sqlite.pragma('foreign_keys = ON')

  const db = createDb(sqlite)

  return {
    db,
    sqlite,
    close: () => sqlite.close(),
  }
}
