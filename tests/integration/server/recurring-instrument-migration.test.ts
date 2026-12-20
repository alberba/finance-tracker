import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

/**
 * #654: la migración 0004 sustituye el `symbol` de texto de reglas y
 * ocurrencias por `instrument_id` y rellena los datos existentes resolviendo
 * el símbolo único del catálogo (símbolo visible o ticker de fuente). Los
 * símbolos ambiguos o sin coincidencia quedan con instrument_id NULL para
 * reparación, sin inventar un instrumento; las reglas no de inversión no
 * cambian.
 */

const NOW = '2026-02-10T00:00:00.000Z'
const MIGRATION = '0004_recurrentes_instrumento_y_cuenta.sql'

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
    ['cash', 'Corriente', 'cash'],
    ['cash-2', 'Ahorro', 'cash'],
    ['inv-1', 'Broker 1', 'investment'],
    ['inv-2', 'Broker 2', 'investment'],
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
     VALUES ('cat-inv', 'owner', 'Inversión', 'investment', 0, ?, ?, 1)`,
    NOW,
    NOW,
  )
  for (const [id, symbol, normalized, market, provider, quote, assetClass] of [
    ['inst-vwce', 'VWCE', 'VWCE', 'XETRA', 'yahoo', 'VWCE.DE', 'etf'],
    ['inst-btc', 'BTC', 'BTC', 'cripto', 'coingecko', 'BTC-EUR', 'crypto'],
    ['inst-xdwh-xetra', 'XDWH', 'XDWH', 'XETRA', 'yahoo', 'XDWH.DE', 'etf'],
    ['inst-xdwh-london', 'XDWH', 'XDWH', 'LONDON', 'yahoo', 'XDWH.L', 'etf'],
  ] as const) {
    insert(
      `INSERT INTO market_instruments
         (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'EUR', ?, ?)`,
      id,
      symbol,
      normalized,
      market,
      provider,
      quote,
      assetClass,
      NOW,
      NOW,
    )
  }

  insert(
    `INSERT INTO transactions
       (id, user_id, account_id, type, date, amount_minor, currency, created_at, updated_at, version)
     VALUES ('tx-1', 'owner', 'cash', 'expense', '2026-02-01', -1000, 'EUR', ?, ?, 1)`,
    NOW,
    NOW,
  )
  const rule = (
    id: string,
    name: string,
    type: string,
    options: {
      symbol?: string | null
      destination?: string | null
      side?: string | null
      units?: string | null
      unitPrice?: string | null
      feeMinor?: number | null
      time?: string | null
      version?: number
    } = {},
  ) => {
    insert(
      `INSERT INTO recurring_rules
         (id, user_id, name, type, account_id, destination_account_id, category_id, amount_minor,
          currency, frequency, next_run_date, status, created_at, updated_at, version, interval,
          start_date, end_date, last_execution_date, symbol, side, units, unit_price, fee_minor,
          time)
       VALUES (?, 'owner', ?, ?, 'cash', ?, 'cat-inv', 20000, 'EUR', 'monthly', '2026-03-01',
               'active', ?, ?, ?, 2, '2026-01-01', NULL, NULL, ?, ?, ?, ?, ?, ?)`,
      id,
      name,
      type,
      options.destination ?? null,
      NOW,
      NOW,
      options.version ?? 1,
      options.symbol ?? null,
      options.side ?? null,
      options.units ?? null,
      options.unitPrice ?? null,
      options.feeMinor ?? null,
      options.time ?? null,
    )
  }
  rule('rule-vwce', 'Compra VWCE', 'investment', {
    symbol: 'VWCE',
    destination: 'inv-1',
    side: 'buy',
    units: '1.5',
    unitPrice: '100.5',
    feeMinor: 50,
    time: '09:00',
    version: 3,
  })
  rule('rule-btc', 'Compra BTC', 'investment', {
    symbol: ' btc-eur ',
    destination: 'inv-2',
    side: 'sell',
    units: '0.25',
    unitPrice: '20000',
    feeMinor: 0,
    time: '10:00',
  })
  rule('rule-ambiguous', 'Compra XDWH', 'investment', {
    symbol: 'XDWH',
    destination: 'inv-1',
    side: 'buy',
    units: '2',
    unitPrice: '50',
  })
  rule('rule-unknown', 'Compra rara', 'investment', {
    symbol: 'NOPE',
    destination: 'inv-1',
    side: 'buy',
    units: '1',
    unitPrice: '10',
  })
  rule('rule-expense', 'Alquiler', 'expense', { symbol: 'VWCE' })
  rule('rule-saving', 'Ahorro', 'saving', { destination: 'cash-2' })

  const pending = (
    id: string,
    ruleId: string,
    options: {
      type?: string | null
      description?: string
      symbol?: string | null
      destination?: string | null
      side?: string | null
      units?: string | null
      unitPrice?: string | null
      feeMinor?: number | null
      time?: string | null
      accountingMonth?: number | null
      transactionId?: string | null
      status?: string
    } = {},
  ) => {
    insert(
      `INSERT INTO pending_movements
         (id, user_id, recurring_rule_id, account_id, category_id, amount_minor, currency,
          due_date, status, created_at, updated_at, version, type, description, symbol, side,
          units, unit_price, fee_minor, time, transaction_id, destination_account_id,
          accounting_month)
       VALUES (?, 'owner', ?, 'cash', 'cat-inv', 20000, 'EUR', '2026-03-01', ?, ?, ?, 1, ?,
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ruleId,
      options.status ?? 'pending',
      NOW,
      NOW,
      options.type ?? null,
      options.description ?? null,
      options.symbol ?? null,
      options.side ?? null,
      options.units ?? null,
      options.unitPrice ?? null,
      options.feeMinor ?? null,
      options.time ?? null,
      options.transactionId ?? null,
      options.destination ?? null,
      options.accountingMonth ?? null,
    )
  }
  pending('pending-vwce', 'rule-vwce', {
    type: 'investment',
    description: 'Compra VWCE',
    symbol: 'VWCE',
    destination: 'inv-1',
    side: 'buy',
    units: '1.5',
    unitPrice: '100.5',
    feeMinor: 50,
    time: '09:00',
  })
  pending('pending-btc', 'rule-btc', {
    type: 'investment',
    description: 'Compra BTC',
    symbol: 'BTC-EUR',
    destination: 'inv-2',
    side: 'buy',
    units: '0.25',
    unitPrice: '20000',
    feeMinor: 0,
    time: '10:00',
    accountingMonth: 4,
    transactionId: 'tx-1',
    status: 'confirmed',
  })
  pending('pending-ambiguous', 'rule-ambiguous', {
    type: 'investment',
    description: 'Compra XDWH',
    symbol: 'XDWH',
    destination: 'inv-1',
    side: 'buy',
    units: '2',
    unitPrice: '50',
  })
  pending('pending-unknown', 'rule-unknown', {
    type: 'investment',
    description: 'Compra rara',
    symbol: 'MISSING',
    destination: 'inv-1',
    side: 'buy',
    units: '1',
    unitPrice: '10',
  })
  pending('pending-expense', 'rule-expense', {
    type: 'expense',
    description: 'Alquiler',
    symbol: 'VWCE',
  })
  pending('pending-saving', 'rule-saving', {
    type: 'saving',
    description: 'Ahorro',
    destination: 'cash-2',
  })
}

function rowsById(db: Database.Database, table: string) {
  return Object.fromEntries(
    (db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>).map((row) => [
      String(row.id),
      row,
    ]),
  )
}

function columns(db: Database.Database, table: string) {
  return db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string
    type: string
    notnull: number
  }>
}

describe('migración de instrumento y cuenta en reglas recurrentes (#654)', () => {
  it('resuelve el símbolo único, deja los ambiguos sin instrumento y no toca las reglas no de inversión', () => {
    preMigrationDir = mkdtempSync(join(tmpdir(), 'pre-654-'))
    const migrationsDir = resolve(process.cwd(), 'migrations')
    for (const file of readdirSync(migrationsDir).filter(
      (name) => name.endsWith('.sql') && name < MIGRATION,
    )) {
      copyFileSync(resolve(migrationsDir, file), join(preMigrationDir, file))
    }

    sqlite = new Database(':memory:')
    migrateLocalDatabase(sqlite, preMigrationDir)
    seedOldShape(sqlite)

    migrateLocalDatabase(sqlite)

    const rules = rowsById(sqlite, 'recurring_rules')
    expect(rules['rule-vwce']).toMatchObject({
      instrument_id: 'inst-vwce',
      destination_account_id: 'inv-1',
      side: 'buy',
      units: '1.5',
      unit_price: '100.5',
      fee_minor: 50,
      time: '09:00',
      interval: 2,
      version: 3,
      amount_minor: 20000,
    })
    expect(rules['rule-btc']).toMatchObject({
      instrument_id: 'inst-btc',
      destination_account_id: 'inv-2',
      side: 'sell',
      units: '0.25',
      unit_price: '20000',
      fee_minor: 0,
    })
    expect(rules['rule-ambiguous']).toMatchObject({
      instrument_id: null,
      destination_account_id: 'inv-1',
    })
    expect(rules['rule-unknown']).toMatchObject({
      instrument_id: null,
      destination_account_id: 'inv-1',
    })
    // Non-investment rules keep their data; a stray old symbol is not used.
    expect(rules['rule-expense']).toMatchObject({
      instrument_id: null,
      name: 'Alquiler',
      amount_minor: 20000,
      category_id: 'cat-inv',
    })
    expect(rules['rule-saving']).toMatchObject({
      instrument_id: null,
      destination_account_id: 'cash-2',
      name: 'Ahorro',
    })

    const pendings = rowsById(sqlite, 'pending_movements')
    expect(pendings['pending-vwce']).toMatchObject({
      instrument_id: 'inst-vwce',
      recurring_rule_id: 'rule-vwce',
      destination_account_id: 'inv-1',
      side: 'buy',
      units: '1.5',
      unit_price: '100.5',
      fee_minor: 50,
      time: '09:00',
      status: 'pending',
    })
    expect(pendings['pending-btc']).toMatchObject({
      instrument_id: 'inst-btc',
      destination_account_id: 'inv-2',
      accounting_month: 4,
      transaction_id: 'tx-1',
      status: 'confirmed',
    })
    expect(pendings['pending-ambiguous']).toMatchObject({ instrument_id: null })
    expect(pendings['pending-unknown']).toMatchObject({ instrument_id: null })
    expect(pendings['pending-expense']).toMatchObject({
      instrument_id: null,
      description: 'Alquiler',
    })
    expect(pendings['pending-saving']).toMatchObject({
      instrument_id: null,
      destination_account_id: 'cash-2',
    })

    for (const table of ['recurring_rules', 'pending_movements']) {
      const cols = columns(sqlite, table)
      expect(cols.map((column) => column.name)).toContain('instrument_id')
      expect(cols.map((column) => column.name)).not.toContain('symbol')
      expect(cols.find((column) => column.name === 'unit_price')).toMatchObject({
        type: 'TEXT',
      })
      const keys = sqlite.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<{
        from: string
        table: string
      }>
      expect(keys.map(({ from, table }) => `${from}->${table}`)).toContain(
        'instrument_id->market_instruments',
      )
    }
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(sqlite.pragma('foreign_key_check')).toEqual([])

    const ruleIndexes = (
      sqlite.prepare(`PRAGMA index_list(recurring_rules)`).all() as Array<{ name: string }>
    ).map((index) => index.name)
    expect(ruleIndexes).toContain('recurring_rules_user_id_idx')
    expect(ruleIndexes).toContain('recurring_rules_user_id_status_next_run_date_idx')
    const pendingIndexes = (
      sqlite.prepare(`PRAGMA index_list(pending_movements)`).all() as Array<{ name: string }>
    ).map((index) => index.name)
    expect(pendingIndexes).toContain('pending_movements_user_id_idx')
    expect(pendingIndexes).toContain('pending_movements_user_id_status_due_date_idx')

    // The tracked runner applies 0004 once; a second run is a no-op.
    const before = JSON.stringify({
      rules: rowsById(sqlite, 'recurring_rules'),
      pendings: rowsById(sqlite, 'pending_movements'),
      migrations: sqlite.prepare('SELECT name FROM local_migrations ORDER BY name').all(),
    })
    migrateLocalDatabase(sqlite)
    const after = JSON.stringify({
      rules: rowsById(sqlite, 'recurring_rules'),
      pendings: rowsById(sqlite, 'pending_movements'),
      migrations: sqlite.prepare('SELECT name FROM local_migrations ORDER BY name').all(),
    })
    expect(after).toBe(before)
    expect(
      sqlite.prepare('SELECT name FROM local_migrations WHERE name = ?').all(MIGRATION),
    ).toEqual([{ name: MIGRATION }])
  })
})
