import { readdirSync, readFileSync } from 'node:fs'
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

function checksInBody(body: string): string[] {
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
  return expressions.sort()
}

/**
 * Every `CHECK (...)` expression of each table in its final shape, after
 * applying every migration in order (added columns bring theirs; rebuilds rename their provisional
 * tables into place; drops remove theirs), by table name.
 */
function migrationChecks(): Map<string, string[]> {
  const dir = new URL('../../migrations/', import.meta.url)
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  const byTable = new Map<string, string[]>()
  const createTable =
    /CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`]?([a-z_][a-z0-9_]*)["`]?\s*\((.*?)\)\s*;/gis
  const dropTable = /DROP TABLE\s+(?:IF EXISTS\s+)?["`]?([a-z_][a-z0-9_]*)["`]?/gi
  const renameTable =
    /ALTER TABLE\s+["`]?([a-z_][a-z0-9_]*)["`]?\s+RENAME TO\s+["`]?([a-z_][a-z0-9_]*)["`]?/gi
  const addColumn = /ALTER TABLE\s+["`]?([a-z_][a-z0-9_]*)["`]?\s+ADD (?:COLUMN\s+)?([^;]*);/gi
  for (const file of files) {
    const sql = readFileSync(new URL(file, dir), 'utf8')
    const events: Array<{ at: number; run: () => void }> = []
    for (const match of sql.matchAll(createTable)) {
      const [, table, body] = match
      events.push({ at: match.index, run: () => byTable.set(table, checksInBody(body)) })
    }
    for (const match of sql.matchAll(dropTable)) {
      const [, table] = match
      events.push({ at: match.index, run: () => byTable.delete(table) })
    }
    for (const match of sql.matchAll(renameTable)) {
      const [, from, to] = match
      events.push({
        at: match.index,
        run: () => {
          const checks = byTable.get(from)
          byTable.delete(from)
          if (checks) byTable.set(to, checks)
        },
      })
    }
    for (const match of sql.matchAll(addColumn)) {
      const [, table, definition] = match
      events.push({
        at: match.index,
        run: () =>
          byTable.set(
            table,
            [...(byTable.get(table) ?? []), ...checksInBody(definition)].toSorted(),
          ),
      })
    }
    for (const event of events.toSorted((a, b) => a.at - b.at)) event.run()
  }
  return byTable
}

/** The `CHECK` expressions Drizzle declares for a table, rendered as SQL. */
function drizzleChecks(table: SQLiteTable): string[] {
  return getTableConfig(table)
    .checks.map((constraint) => normalize(dialect.sqlToQuery(constraint.value).sql))
    .sort()
}

describe('Drizzle declara los mismos CHECK que las migraciones', () => {
  it('ningún CHECK de la forma final de una tabla baja sin su espejo en el esquema Drizzle', () => {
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
