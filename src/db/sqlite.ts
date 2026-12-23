/**
 * The one database driver: SQLite through `better-sqlite3`, behind an async
 * Drizzle client.
 *
 * `better-sqlite3` is synchronous and a request awaits between queries, so
 * several requests share one physical connection at once. Every query goes
 * through a queue per connection, and `runInTransaction` owns the connection
 * for its whole async callback (`BEGIN IMMEDIATE` … `COMMIT`/`ROLLBACK`): other
 * requests wait, never see its pending writes and never join its rollback.
 * Transaction control belongs to that owner only, so SQL that tries to open,
 * end or nest a transaction is rejected.
 */

import type Database from 'better-sqlite3'
import { drizzle, type SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy'
import { AsyncLocalStorage } from 'node:async_hooks'
import * as schema from './schema'

/**
 * The client every repository receives. Its inherited Drizzle
 * `db.transaction()` is refused by this driver (transaction control must go
 * through {@link runInTransaction} or `db.batch`), so callers must not use it.
 */
export type Db = SqliteRemoteDatabase<typeof schema>

type Method = 'run' | 'all' | 'values' | 'get'

const TRANSACTION_CONTROL =
  /^(?:\s|;|--[^\n]*(?:\n|$)|\/\*(?:[^*]|\*(?!\/))*\*\/)*(begin|savepoint|commit|rollback|release|end)\b/i

class SqliteConnection {
  private owner = new AsyncLocalStorage<{ active: boolean }>()
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly sqlite: Database.Database) {}

  /** Runs `fn` after every queued access, or right away inside the owning transaction. */
  private access<T>(fn: () => T | Promise<T>): Promise<T> {
    const owner = this.owner.getStore()
    if (owner) {
      if (!owner.active) return Promise.reject(new Error('SQLite transaction has ended.'))
      return Promise.resolve().then(fn)
    }
    const result = this.tail.then(fn)
    this.tail = result.catch(() => {})
    return result
  }

  private execute(sql: string, params: unknown[], method: Method): { rows: unknown } {
    if (TRANSACTION_CONTROL.test(sql)) {
      throw new Error('Transaction control must use runInTransaction or batch.')
    }
    const statement = this.sqlite.prepare(sql)
    if (!statement.reader) {
      statement.run(...params)
      return { rows: [] }
    }
    if (method === 'get') return { rows: statement.raw().get(...params) }
    return { rows: statement.raw().all(...params) }
  }

  query(sql: string, params: unknown[], method: Method) {
    return this.access(() => this.execute(sql, params, method))
  }

  /**
   * Identifies the current content of the database: `total_changes()` moves
   * with every write of this connection and `data_version` with every commit
   * of any other. Same token, same data.
   */
  contentToken(): Promise<string> {
    return this.access(() => {
      const own = this.sqlite.prepare('SELECT total_changes()').pluck().get()
      return `${own}:${this.sqlite.pragma('data_version', { simple: true })}`
    })
  }

  /** All statements commit together or none does, also inside a transaction. */
  batch(queries: { sql: string; params: unknown[]; method: Method }[]) {
    return this.access(() =>
      this.sqlite.transaction(() =>
        queries.map(({ sql, params, method }) => this.execute(sql, params, method)),
      )(),
    )
  }

  transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.owner.getStore()) {
      return Promise.reject(new Error('Nested SQLite transactions are unsupported.'))
    }
    return this.access(async () => {
      this.sqlite.exec('BEGIN IMMEDIATE')
      const owner = { active: true }
      try {
        const result = await this.owner.run(owner, fn)
        this.sqlite.exec('COMMIT')
        return result
      } catch (error) {
        if (this.sqlite.inTransaction) this.sqlite.exec('ROLLBACK')
        throw error
      } finally {
        owner.active = false
      }
    })
  }
}

const connections = new WeakMap<Database.Database, SqliteConnection>()
const connectionByDb = new WeakMap<Db, SqliteConnection>()

/** The queue of a physical connection, shared by every client opened on it. */
export function connectionOf(sqlite: Database.Database): SqliteConnection {
  let connection = connections.get(sqlite)
  if (!connection) {
    connection = new SqliteConnection(sqlite)
    connections.set(sqlite, connection)
  }
  return connection
}

/** A schema-typed Drizzle client over `sqlite`. */
export function createDb(sqlite: Database.Database): Db {
  const connection = connectionOf(sqlite)
  // The proxy's `rows` typing assumes arrays; `get` queries return one row
  // (or `undefined`), so the cast bridges that shape difference.
  const db = drizzle(
    (sql, params, method) => connection.query(sql, params, method) as Promise<{ rows: never[] }>,
    (queries) => connection.batch(queries) as Promise<{ rows: never[] }[]>,
    { schema },
  )
  connectionByDb.set(db, connection)
  return db
}

/** The token of the database's current content; it changes with any write, whoever makes it. */
export function contentToken(db: Db): Promise<string> {
  const connection = connectionByDb.get(db)
  if (!connection) throw new Error('This client was not opened with createDb.')
  return connection.contentToken()
}

/** Runs `fn` as one transaction that owns the connection until it settles. */
export function runInTransaction<T>(db: Db, fn: (db: Db) => Promise<T>): Promise<T> {
  const connection = connectionByDb.get(db)
  if (!connection) throw new Error('This client was not opened with createDb.')
  return connection.transaction(() => fn(db))
}
