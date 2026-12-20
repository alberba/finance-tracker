import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

/**
 * #505: la migración 0003 convierte los precios unitarios en céntimos
 * (`price_minor` / `unit_price_minor`) a TEXT decimal normalizado sin pérdida,
 * en las tres tablas que los guardan, y el runner la reaplica sin cambios.
 */

const NOW = '2026-02-10T00:00:00.000Z'
const MIGRATION = '0003_precio_unitario_decimal.sql'
const PRICES = [0, 1, 5, 10, 50, 100, 1234, 12050, 7695300, 11695869]
const EXPECTED = ['0', '0.01', '0.05', '0.1', '0.5', '1', '12.34', '120.5', '76953', '116958.69']

let sqlite: Database.Database | undefined
let preMigrationDir: string | undefined

afterEach(() => {
  sqlite?.close()
  sqlite = undefined
  if (preMigrationDir) rmSync(preMigrationDir, { recursive: true, force: true })
  preMigrationDir = undefined
})

function seedOldShape(db: Database.Database) {
  const insert = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...params)
  insert(
    'INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
    'owner',
    'owner@example.test',
    NOW,
    NOW,
  )
  for (const [id, name, kind] of [
    ['broker', 'Broker', 'cash'],
    ['crypto', 'Crypto', 'investment'],
  ] as const) {
    insert(
      `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, created_at, updated_at, version)
       VALUES (?, 'owner', ?, ?, 'EUR', 0, ?, ?, 1)`,
      id,
      name,
      kind,
      NOW,
      NOW,
    )
  }
  insert(
    `INSERT INTO categories (id, user_id, name, kind, sort_order, created_at, updated_at, version)
     VALUES ('cat-inv', 'owner', 'Crypto', 'investment', 0, ?, ?, 1)`,
    NOW,
    NOW,
  )
  insert(
    `INSERT INTO market_instruments
       (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
     VALUES ('shib', 'SHIB', 'SHIB', 'cripto', 'coingecko', NULL, NULL, 'crypto', 'EUR', ?, ?)`,
    NOW,
    NOW,
  )

  PRICES.forEach((priceMinor, index) => {
    const transactionId = `tx-${index}`
    const detailId = `detail-${index}`
    insert(
      `INSERT INTO transactions
         (id, user_id, account_id, category_id, destination_account_id, type, date, description,
          amount_minor, currency, created_at, updated_at, version)
       VALUES (?, 'owner', 'broker', 'cat-inv', 'crypto', 'investment', ?, ?, 2468, 'EUR', ?, ?, 1)`,
      transactionId,
      `2026-01-${String(index + 1).padStart(2, '0')}`,
      `Compra ${index}`,
      NOW,
      NOW,
    )
    insert(
      `INSERT INTO investment_trade_details
         (id, user_id, transaction_id, instrument_id, side, quantity, price_minor, fee_minor,
          currency, created_at, updated_at)
       VALUES (?, 'owner', ?, 'shib', 'buy', '2000000', ?, 25, 'EUR', ?, ?)`,
      detailId,
      transactionId,
      priceMinor,
      NOW,
      NOW,
    )
  })

  insert(
    `INSERT INTO recurring_rules
       (id, user_id, name, type, account_id, category_id, amount_minor, currency, frequency,
        start_date, next_run_date, status, created_at, updated_at, version)
     VALUES ('rule-null', 'owner', 'Alquiler', 'expense', 'broker', NULL, 90000, 'EUR', 'monthly',
             '2026-01-01', '2026-02-01', 'active', ?, ?, 1)`,
    NOW,
    NOW,
  )
  const rule = `INSERT INTO recurring_rules
       (id, user_id, name, type, account_id, destination_account_id, category_id, amount_minor, currency, frequency,
        start_date, next_run_date, symbol, side, units, unit_price_minor, fee_minor, time, status,
        created_at, updated_at, version)
     VALUES ('rule-price', 'owner', 'Compra SHIB', 'investment', 'broker', 'crypto', 'cat-inv', 2468, 'EUR', 'monthly',
             '2026-01-01', '2026-02-01', 'SHIB', 'buy', '2000000', ?, 0, '10:00', 'active', ?, ?, 1)`
  insert(rule, 7695300, NOW, NOW)

  insert(
    `INSERT INTO pending_movements
       (id, user_id, recurring_rule_id, account_id, category_id, amount_minor, currency, due_date,
        accounting_month, type, description, symbol, side, units, unit_price_minor, fee_minor, time,
        transaction_id, status, created_at, updated_at, version, destination_account_id)
     VALUES ('pending-null', 'owner', 'rule-null', 'broker', NULL, 90000, 'EUR', '2026-02-01',
             NULL, 'expense', 'Alquiler', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'pending', ?, ?, 1, NULL)`,
    NOW,
    NOW,
  )
  insert(
    `INSERT INTO pending_movements
       (id, user_id, recurring_rule_id, account_id, category_id, amount_minor, currency, due_date,
        accounting_month, type, description, symbol, side, units, unit_price_minor, fee_minor, time,
        transaction_id, status, created_at, updated_at, version, destination_account_id)
     VALUES ('pending-price', 'owner', 'rule-price', 'broker', 'cat-inv', 2468, 'EUR', '2026-03-01',
             3, 'investment', 'Compra SHIB', 'SHIB', 'buy', '2000000', 5, 10, '10:00', NULL, 'pending', ?, ?, 1, 'crypto')`,
    NOW,
    NOW,
  )
}

function tableColumns(db: Database.Database, table: string) {
  return db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string
    type: string
    notnull: number
  }>
}

function rowsById(db: Database.Database, table: string) {
  return Object.fromEntries(
    (db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>).map((row) => [
      String(row.id),
      row,
    ]),
  )
}

describe('migración de precio unitario decimal (#505)', () => {
  it('convierte los céntimos existentes sin pérdida y se reaplica sin cambios', () => {
    preMigrationDir = mkdtempSync(join(tmpdir(), 'pre-505-'))
    const migrationsDir = resolve(process.cwd(), 'migrations')
    for (const file of readdirSync(migrationsDir).filter(
      (name) => name.endsWith('.sql') && name < MIGRATION,
    )) {
      copyFileSync(resolve(migrationsDir, file), join(preMigrationDir, file))
    }

    sqlite = new Database(':memory:')
    migrateLocalDatabase(sqlite, preMigrationDir)
    seedOldShape(sqlite)

    // First application of 0003 through the tracked runner.
    migrateLocalDatabase(sqlite)

    const details = rowsById(sqlite, 'investment_trade_details')
    PRICES.forEach((priceMinor, index) => {
      const row = details[`detail-${index}`]
      expect(row, `detail-${index}`).toMatchObject({
        unit_price: EXPECTED[index],
        fee_minor: 25,
        quantity: '2000000',
        currency: 'EUR',
      })
      expect(Math.round(Number(row.unit_price) * 100)).toBe(priceMinor)
    })
    const transactions = rowsById(sqlite, 'transactions')
    expect(transactions['tx-0']).toMatchObject({ amount_minor: 2468, version: 1 })

    const rules = rowsById(sqlite, 'recurring_rules')
    expect(rules['rule-null']).toMatchObject({ unit_price: null, amount_minor: 90000 })
    expect(rules['rule-price']).toMatchObject({
      unit_price: '76953',
      fee_minor: 0,
      amount_minor: 2468,
    })

    const pendings = rowsById(sqlite, 'pending_movements')
    expect(pendings['pending-null']).toMatchObject({ unit_price: null, amount_minor: 90000 })
    expect(pendings['pending-price']).toMatchObject({
      unit_price: '0.05',
      fee_minor: 10,
      amount_minor: 2468,
    })

    const detailColumns = tableColumns(sqlite, 'investment_trade_details')
    expect(detailColumns.find((column) => column.name === 'unit_price')).toMatchObject({
      type: 'TEXT',
      notnull: 1,
    })
    expect(detailColumns.map((column) => column.name)).not.toContain('price_minor')
    for (const table of ['recurring_rules', 'pending_movements']) {
      const columns = tableColumns(sqlite, table)
      expect(columns.find((column) => column.name === 'unit_price')).toMatchObject({
        type: 'TEXT',
        notnull: 0,
      })
      expect(columns.map((column) => column.name)).not.toContain('unit_price_minor')
    }

    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(sqlite.pragma('foreign_key_check')).toEqual([])
    expect(() =>
      sqlite!
        .prepare(`UPDATE investment_trade_details SET side = 'other' WHERE id = 'detail-0'`)
        .run(),
    ).toThrow(/check/i)
    const indexes = (
      sqlite.prepare(`PRAGMA index_list(investment_trade_details)`).all() as Array<{ name: string }>
    ).map((index) => index.name)
    expect(indexes).toContain('investment_trade_details_transaction_id_unique')
    expect(indexes).toContain('investment_trade_details_user_id_idx')

    // A second run of the runner is a no-op over the migrated data.
    const before = JSON.stringify({
      details: details,
      rules,
      pendings,
      migrations: sqlite.prepare('SELECT name FROM local_migrations ORDER BY name').all(),
    })
    migrateLocalDatabase(sqlite)
    const after = JSON.stringify({
      details: rowsById(sqlite, 'investment_trade_details'),
      rules: rowsById(sqlite, 'recurring_rules'),
      pendings: rowsById(sqlite, 'pending_movements'),
      migrations: sqlite.prepare('SELECT name FROM local_migrations ORDER BY name').all(),
    })
    expect(after).toBe(before)
    expect(
      sqlite
        .prepare('SELECT name FROM local_migrations WHERE name = ?')
        .all(MIGRATION),
    ).toEqual([{ name: MIGRATION }])
  })
})
