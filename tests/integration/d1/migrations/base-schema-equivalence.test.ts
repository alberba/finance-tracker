import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * Temporary equivalence check for #615: the squashed base migration must
 * reproduce, object for object, the schema the old chain produced. This
 * test is removed together with the old chain once it has passed; its
 * result is recorded in the ticket report instead of staying in the suite.
 */

const MIGRATIONS_DIR = resolve(process.cwd(), 'migrations')
const BASE = '0000_base.sql'

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
}

function applyFile(sqlite: Database.Database, file: string): void {
  const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8')
  for (const statement of sql
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)) {
    sqlite.exec(statement)
  }
}

function buildDb(files: string[]): Database.Database {
  const sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  for (const file of files) applyFile(sqlite, file)
  return sqlite
}

function normalizeSql(sql: string | null): string | null {
  return sql === null ? null : sql.replace(/\s+/g, ' ').trim()
}

function masterRows(sqlite: Database.Database): unknown[] {
  return (
    sqlite
      .prepare(
        `SELECT type, name, tbl_name, sql FROM sqlite_master
         WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`,
      )
      .all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>
  ).map((row) => ({ ...row, sql: normalizeSql(row.sql) }))
}

function tableColumns(sqlite: Database.Database, table: string): unknown[] {
  return (
    sqlite.prepare(`PRAGMA table_info('${table}')`).all() as Array<{
      cid: number
      name: string
      type: string
      notnull: number
      dflt_value: string | null
      pk: number
    }>
  ).map(({ cid, name, type, notnull, dflt_value, pk }) => ({
    cid,
    name,
    type,
    notnull,
    dflt_value,
    pk,
  }))
}

function tableForeignKeys(sqlite: Database.Database, table: string): unknown[] {
  return sqlite.prepare(`PRAGMA foreign_key_list('${table}')`).all()
}

describe('migración base equivalente a la cadena antigua (#615)', () => {
  const open: Database.Database[] = []

  afterEach(() => {
    for (const sqlite of open.splice(0)) sqlite.close()
  })

  it('produce idéntico sqlite_master (tablas, columnas, índices y triggers)', () => {
    const oldChain = migrationFiles().filter((name) => name !== BASE)
    expect(oldChain.length).toBeGreaterThan(1)

    const fromOldChain = buildDb(oldChain)
    const fromBase = buildDb([BASE])
    open.push(fromOldChain, fromBase)

    expect(masterRows(fromBase)).toEqual(masterRows(fromOldChain))

    const tables = (
      fromOldChain
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    for (const table of tables) {
      expect(tableColumns(fromBase, table), table).toEqual(tableColumns(fromOldChain, table))
      expect(tableForeignKeys(fromBase, table), table).toEqual(
        tableForeignKeys(fromOldChain, table),
      )
    }
  })
})
