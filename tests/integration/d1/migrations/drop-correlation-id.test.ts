import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const MIGRATIONS_DIR = resolve(process.cwd(), 'migrations')
const MIGRATION = '0027_drop_correlation_id.sql'
const NOW = '2026-12-10T00:00:00.000Z'
const USER = 'correlation-user'
const TABLES_WITH_CORRELATION_ID = [
  'accounts',
  'categories',
  'twr_liquidity_accounts',
  'transactions',
  'subscriptions',
  'recurring_rules',
  'pending_movements',
  'budget_entries',
  'goals',
  'wealth_snapshots',
  'contributions',
  'stockevents_symbol_mappings',
  'market_instruments',
]

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
}

function statements(file: string): string[] {
  return readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)
}

function run(sqlite: Database.Database, file: string): void {
  for (const statement of statements(file)) sqlite.exec(statement)
}

/** Every migration except the one under test, so rows can be seeded in the old shape. */
function applyAllExceptTarget(sqlite: Database.Database): void {
  for (const file of migrationFiles()) {
    if (file === MIGRATION) continue
    run(sqlite, file)
  }
}

function columnNames(sqlite: Database.Database, table: string): string[] {
  return (sqlite.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  )
}

/**
 * Rows in the shape the migration finds in production: an investment detail
 * whose symbol was never stored (only its catalog instrument knows it) and a
 * Stock Events mapping whose external symbol is blank, the user's symbol
 * living only in the correlation column.
 */
function seedRows(sqlite: Database.Database): void {
  sqlite
    .prepare('INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(USER, 'correlation@example.com', NOW, NOW)
  sqlite
    .prepare(
      `INSERT INTO market_instruments (id, legacy_id, symbol, normalized_symbol, provider, currency, created_at, updated_at)
       VALUES ('instrument-btc', 'btc', 'BTC', 'BTC', 'yahoo', 'EUR', ?, ?)`,
    )
    .run(NOW, NOW)
  sqlite
    .prepare(
      `INSERT INTO accounts (id, user_id, legacy_id, kind, name, opening_balance_minor, currency, created_at, updated_at, version)
       VALUES ('account-1', ?, 'cuenta', 'investment', 'Inversión', 0, 'EUR', ?, ?, 1)`,
    )
    .run(USER, NOW, NOW)
  sqlite
    .prepare(
      `INSERT INTO categories (id, user_id, legacy_id, name, kind, sort_order, created_at, updated_at, version)
       VALUES ('category-1', ?, 'Inversión', 'Inversión', 'investment', 0, ?, ?, 1)`,
    )
    .run(USER, NOW, NOW)
  sqlite
    .prepare(
      `INSERT INTO transactions (id, user_id, legacy_id, account_id, category_id, type, date, amount_minor, currency, created_at, updated_at, version)
       VALUES ('tx-1', ?, 'tx-local', 'account-1', 'category-1', 'investment', '2026-01-10', 10000, 'EUR', ?, ?, 1)`,
    )
    .run(USER, NOW, NOW)
  sqlite
    .prepare(
      `INSERT INTO investment_trade_details (id, user_id, transaction_id, instrument_id, symbol, side, quantity, price_minor, fee_minor, currency, created_at, updated_at)
       VALUES ('trade-1', ?, 'tx-1', 'instrument-btc', NULL, 'buy', '1', 10000, 0, 'EUR', ?, ?)`,
    )
    .run(USER, NOW, NOW)
  sqlite
    .prepare(
      `INSERT INTO stockevents_symbol_mappings (id, user_id, legacy_id, category_id, stockevents_symbol, sync, created_at, updated_at, version)
       VALUES ('mapping-1', ?, 'VWCE', 'category-1', '', 1, ?, ?, 1)`,
    )
    .run(USER, NOW, NOW)
}

describe('migración que rellena los símbolos y borra el id de correlación', () => {
  let sqlite: Database.Database

  beforeEach(() => {
    sqlite = new Database(':memory:')
    sqlite.pragma('foreign_keys = ON')
  })

  afterEach(() => {
    sqlite.close()
  })

  it('tras la migración, todo instrumento con detalle tiene símbolo y ningún mapeo lo pierde', () => {
    applyAllExceptTarget(sqlite)
    seedRows(sqlite)

    run(sqlite, MIGRATION)

    expect(
      sqlite.prepare('SELECT symbol FROM investment_trade_details WHERE id = ?').get('trade-1'),
    ).toEqual({ symbol: 'BTC' })
    expect(
      sqlite
        .prepare(
          'SELECT stockevents_symbol AS symbol FROM stockevents_symbol_mappings WHERE id = ?',
        )
        .get('mapping-1'),
    ).toEqual({ symbol: 'VWCE' })
    expect(
      sqlite.prepare('SELECT symbol FROM market_instruments WHERE id = ?').get('instrument-btc'),
    ).toEqual({ symbol: 'BTC' })
  })

  it('tras la migración, ninguna tabla conserva la columna de correlación', () => {
    applyAllExceptTarget(sqlite)
    seedRows(sqlite)

    run(sqlite, MIGRATION)

    for (const table of TABLES_WITH_CORRELATION_ID) {
      expect(columnNames(sqlite, table), table).not.toContain('legacy_id')
    }
  })
})
