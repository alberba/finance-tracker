import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { getTableConfig, SQLiteSyncDialect, type SQLiteTable } from 'drizzle-orm/sqlite-core'
import * as schema from '../../src/db/schema'

const dialect = new SQLiteSyncDialect()

function normalize(sql: string): string {
  return sql
    .toLowerCase()
    .replace(/["`]/g, '')
    .replace(/\b[a-z_][a-z0-9_]*\./g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/;$/, '')
}

/** Every `CHECK (...)` expression of each `CREATE TABLE` in the base migration, by table name. */
function migrationChecks(): Map<string, string[]> {
  const sql = readFileSync(new URL('../../migrations/0000_base.sql', import.meta.url), 'utf8')
  const byTable = new Map<string, string[]>()
  const createTable =
    /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?([a-z_][a-z0-9_]*)["`]?\s*\((.*?)\)\s*;/gis
  for (const match of sql.matchAll(createTable)) {
    const [, table, body] = match
    const expressions: string[] = []
    let from = 0
    for (;;) {
      const at = body.toLowerCase().indexOf('check', from)
      if (at < 0) break
      const open = body.indexOf('(', at)
      let depth = 0
      let close = open
      for (; close < body.length; close++) {
        if (body[close] === '(') depth++
        else if (body[close] === ')' && --depth === 0) break
      }
      expressions.push(normalize(body.slice(open + 1, close)))
      from = close + 1
    }
    if (expressions.length) byTable.set(table, expressions.sort())
  }
  return byTable
}

/** The `CHECK` expressions Drizzle declares for a table, rendered as SQL. */
function drizzleChecks(table: SQLiteTable): string[] {
  return getTableConfig(table)
    .checks.map((constraint) => normalize(dialect.sqlToQuery(constraint.value).sql))
    .sort()
}

describe('Drizzle declara los mismos CHECK que la migración base', () => {
  it('ningún CHECK de la migración baja sin su espejo en el esquema Drizzle', () => {
    const tablesByName = new Map<string, SQLiteTable>()
    for (const value of Object.values(schema)) {
      if (typeof value === 'object' && value !== null && Symbol.for('drizzle:Name') in value) {
        const table = value as SQLiteTable
        tablesByName.set(getTableConfig(table).name, table)
      }
    }
    for (const [tableName, expected] of migrationChecks()) {
      const table = tablesByName.get(tableName)
      expect(table, `tabla ${tableName} en el esquema Drizzle`).toBeDefined()
      expect(drizzleChecks(table!), tableName).toEqual(expected)
    }
  })
})
