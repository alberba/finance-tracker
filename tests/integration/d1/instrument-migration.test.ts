import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyInstrumentMigrationPlan,
  assertInstrumentMigrationExecutable,
  buildInstrumentMigrationPlan,
  formatInstrumentMigrationPlan,
} from '../../../scripts/lib/instrument-migration'

/**
 * Migración de datos de #622 sobre datos con la forma actual: dos catálogos
 * BTC (Yahoo `BTC-EUR` y CoinGecko `BTC`), una operación solo con símbolo,
 * una apuntando al instrumento equivocado y títulos iniciales/manuales en
 * la ficha. La base se construye con `0000` + `0001` (el paso de esquema
 * que corre antes del script en producción) y, tras aplicar el plan, debe
 * aceptar `0002`.
 */

const NOW = '2026-02-10T00:00:00.000Z'

function applyMigrationFile(sqlite: Database.Database, name: string) {
  const sql = readFileSync(resolve(process.cwd(), 'migrations', name), 'utf8')
  for (const statement of sql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)) {
    sqlite.exec(statement)
  }
}

let sqlite: Database.Database

beforeEach(() => {
  sqlite = new Database(':memory:')
  sqlite.pragma('foreign_keys = ON')
  applyMigrationFile(sqlite, '0000_base.sql')
  applyMigrationFile(sqlite, '0001_instrumento_identidad.sql')
  seedCurrentShape(sqlite)
})

afterEach(() => sqlite.close())

function seedCurrentShape(db: Database.Database) {
  const insert = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...params)
  insert(
    `INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)`,
    'owner',
    'owner@example.test',
    NOW,
    NOW,
  )
  insert(
    `INSERT INTO users (id, email, display_name, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)`,
    'other',
    'other@example.test',
    NOW,
    NOW,
  )
  for (const [id, userId, name, kind] of [
    ['broker', 'owner', 'Broker', 'cash'],
    ['cripto-acc', 'owner', 'Crypto', 'investment'],
    ['fondos-acc', 'owner', 'Fondos Indexados', 'investment'],
  ] as const) {
    insert(
      `INSERT INTO accounts (id, user_id, name, kind, currency, opening_balance_minor, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, 'EUR', 0, ?, ?, 1)`,
      id,
      userId,
      name,
      kind,
      NOW,
      NOW,
    )
  }
  for (const [id, name] of [
    ['cat-crypto', 'Crypto'],
    ['cat-fondos', 'Fondos Indexados'],
  ] as const) {
    insert(
      `INSERT INTO categories (id, user_id, name, kind, sort_order, created_at, updated_at, version)
       VALUES (?, 'owner', ?, 'investment', 0, ?, ?, 1)`,
      id,
      name,
      NOW,
      NOW,
    )
  }
  for (const [id, symbol, normalized, provider] of [
    ['btc-yahoo', 'BTC-EUR', 'BTC-EUR', 'yahoo'],
    ['btc-cg', 'BTC', 'BTC', 'coingecko'],
    ['vwce-cat', 'VWCE.DE', 'VWCE.DE', 'yahoo'],
  ] as const) {
    insert(
      `INSERT INTO market_instruments (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, NULL, NULL, ?, 'EUR', ?, ?)`,
      id,
      symbol,
      normalized,
      provider,
      id === 'vwce-cat' ? 'etf' : 'crypto',
      NOW,
      NOW,
    )
  }
  const config = (value: object) => JSON.stringify(value)
  insert(
    `INSERT INTO user_instruments (id, user_id, instrument_id, category_id, alias, quote_config, created_at, updated_at, version)
     VALUES ('ficha-btc-yahoo', 'owner', 'btc-yahoo', 'cat-crypto', 'cripto-acc', ?, ?, ?, 1)`,
    config({
      symbol: 'BTC',
      type: 'crypto',
      market: '',
      currency: 'EUR',
      provider: 'yahoo',
      quoteSymbol: 'BTC-EUR',
      active: true,
      openingUnits: 0.5,
    }),
    NOW,
    NOW,
  )
  insert(
    `INSERT INTO user_instruments (id, user_id, instrument_id, category_id, alias, quote_config, created_at, updated_at, version)
     VALUES ('ficha-btc-cg', 'owner', 'btc-cg', 'cat-crypto', 'cripto-acc', ?, ?, ?, 1)`,
    config({
      symbol: 'BTC',
      type: 'crypto',
      market: '',
      currency: 'EUR',
      provider: 'coingecko',
      active: true,
    }),
    NOW,
    NOW,
  )
  insert(
    `INSERT INTO user_instruments (id, user_id, instrument_id, category_id, alias, quote_config, created_at, updated_at, version)
     VALUES ('ficha-vwce', 'owner', 'vwce-cat', 'cat-fondos', 'fondos-acc', ?, ?, ?, 1)`,
    config({
      symbol: 'VWCE',
      type: 'etf',
      market: 'XETRA',
      currency: 'EUR',
      provider: 'yahoo',
      quoteSymbol: 'VWCE.DE',
      active: true,
      holdingUnits: 12,
      holdingsAsOf: '2026-02-01',
      holdingsSource: 'manual',
    }),
    NOW,
    NOW,
  )
  insert(
    `INSERT INTO user_instruments (id, user_id, instrument_id, category_id, alias, quote_config, created_at, updated_at, version)
     VALUES ('ficha-other', 'other', 'btc-cg', NULL, NULL, ?, ?, ?, 1)`,
    config({
      symbol: 'BTC',
      type: 'crypto',
      market: '',
      currency: 'EUR',
      provider: 'coingecko',
      active: true,
    }),
    NOW,
    NOW,
  )
  const trade = (
    id: string,
    date: string,
    categoryId: string,
    amountMinor: number,
    instrumentId: string | null,
    symbol: string | null,
    quantity: string,
    priceMinor: number,
  ) => {
    insert(
      `INSERT INTO transactions (id, user_id, account_id, category_id, destination_account_id, type, date, description, amount_minor, currency, time, declared, accounting_month, external_id, remote_operation, created_at, updated_at, version)
       VALUES (?, 'owner', 'broker', ?, NULL, 'investment', ?, ?, ?, 'EUR', NULL, 0, NULL, NULL, NULL, ?, ?, 1)`,
      id,
      categoryId,
      date,
      `Mov ${id}`,
      amountMinor,
      NOW,
      NOW,
    )
    insert(
      `INSERT INTO investment_trade_details (id, user_id, transaction_id, instrument_id, symbol, side, quantity, price_minor, fee_minor, currency, created_at, updated_at)
       VALUES (?, 'owner', ?, ?, ?, 'buy', ?, ?, 0, 'EUR', ?, ?)`,
      `detail-${id}`,
      id,
      instrumentId,
      symbol,
      quantity,
      priceMinor,
      NOW,
      NOW,
    )
  }
  trade('t-btc', '2026-01-05', 'cat-crypto', 500000, 'btc-cg', 'BTC', '0.1', 5000000)
  trade('t-eth-symbol', '2026-01-06', 'cat-crypto', 200000, null, 'ETH', '1', 200000)
  trade('t-vwce', '2026-01-10', 'cat-fondos', 100000, 'vwce-cat', 'VWCE', '10', 10000)
  trade('t-wrong', '2026-01-07', 'cat-crypto', 300000, 'btc-yahoo', 'ETH', '1.5', 200000)
}

describe('migración de datos de instrumentos (#622)', () => {
  it('el plan en seco lista fusiones, reapuntados, destinos y aperturas sin escribir nada', () => {
    const before = (sqlite.prepare(`SELECT COUNT(*) AS n FROM transactions`).get() as { n: number })
      .n
    const plan = buildInstrumentMigrationPlan(sqlite, 'owner')
    const text = formatInstrumentMigrationPlan(plan)

    expect(plan.merges).toHaveLength(1)
    expect(plan.newInstruments.map((created) => created.symbol)).toEqual(['ETH'])
    expect(plan.openings).toEqual([
      expect.objectContaining({ symbol: 'BTC', units: 0.5, destinationAccountId: 'cripto-acc' }),
      expect.objectContaining({
        symbol: 'VWCE',
        units: 2,
        date: '2026-02-01',
        destinationAccountId: 'fondos-acc',
      }),
    ])
    expect(plan.movements.map((m) => m.transactionId).toSorted()).toEqual([
      't-btc',
      't-eth-symbol',
      't-vwce',
      't-wrong',
    ])
    expect(text).toContain('Aperturas a crear: 2')
    expect(plan.blocked).toEqual([])
    expect(
      (sqlite.prepare(`SELECT COUNT(*) AS n FROM transactions`).get() as { n: number }).n,
    ).toBe(before)
  })

  it('al aplicar: catálogo único por (símbolo, mercado), todo reapuntado y con destino, aperturas creadas y 0002 aplicable', () => {
    const plan = buildInstrumentMigrationPlan(sqlite, 'owner')
    applyInstrumentMigrationPlan(sqlite, 'owner', plan)

    const catalogs = sqlite
      .prepare(`SELECT * FROM market_instruments ORDER BY normalized_symbol, market`)
      .all() as Array<Record<string, unknown>>
    expect(catalogs.map((c) => [c.normalized_symbol, c.market])).toEqual([
      ['BTC', 'cripto'],
      ['ETH', 'cripto'],
      ['VWCE', 'XETRA'],
    ])
    const vwce = catalogs.find((c) => c.normalized_symbol === 'VWCE')!
    expect(vwce).toMatchObject({ symbol: 'VWCE', provider: 'yahoo', quote_symbol: 'VWCE.DE' })

    const trades = sqlite
      .prepare(
        `SELECT t.id, t.destination_account_id AS dest, d.instrument_id AS inst, d.side
           FROM transactions t JOIN investment_trade_details d ON d.transaction_id = t.id
          ORDER BY t.date, t.id`,
      )
      .all() as Array<Record<string, unknown>>
    for (const trade of trades) {
      expect(trade.dest, trade.id as string).not.toBeNull()
      expect(trade.inst, trade.id as string).not.toBeNull()
    }
    const openings = trades.filter((t) => t.side === 'opening')
    expect(openings).toHaveLength(2)

    const fichas = sqlite
      .prepare(
        `SELECT user_id, instrument_id FROM user_instruments ORDER BY user_id, instrument_id`,
      )
      .all() as Array<Record<string, unknown>>
    // BTC de owner deduplicada (1), su VWCE (1), la de ETH creada al
    // reapuntar sus operaciones (1) y la del otro usuario al superviviente.
    expect(fichas.filter((f) => f.user_id === 'owner')).toHaveLength(3)
    expect(fichas.filter((f) => f.user_id === 'other')).toHaveLength(1)
    expect(fichas.find((f) => f.user_id === 'other')?.instrument_id).toBe(
      catalogs.find((c) => c.normalized_symbol === 'BTC')!.id,
    )

    // Idempotente sobre la misma forma intermedia.
    const again = buildInstrumentMigrationPlan(sqlite, 'owner')
    expect(again.merges).toEqual([])
    expect(again.movements).toEqual([])
    expect(again.openings).toEqual([])
    expect(again.blocked).toEqual([])

    // Y la base ya acepta el paso obligatorio de esquema.
    applyMigrationFile(sqlite, '0002_instrumento_obligatorio.sql')
    const userColumns = (
      sqlite.prepare(`PRAGMA table_info(user_instruments)`).all() as Array<{ name: string }>
    ).map((c) => c.name)
    expect(userColumns).not.toContain('quote_config')
    expect(userColumns).not.toContain('alias')
    const detailColumns = sqlite
      .prepare(`PRAGMA table_info(investment_trade_details)`)
      .all() as Array<{ name: string; notnull: number }>
    expect(detailColumns.map((c) => c.name)).not.toContain('symbol')
    expect(detailColumns.find((c) => c.name === 'instrument_id')?.notnull).toBe(1)
  })

  it('una operación sin cuenta resoluble bloquea la ejecución', () => {
    // Un instrumento sin ficha del dueño y sin categoría: no hay alias ni
    // categoría de la que sacar su cuenta destino.
    sqlite
      .prepare(
        `INSERT INTO market_instruments (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
         VALUES ('orphan-cat', 'ORPH', 'ORPH', '', NULL, NULL, NULL, 'etf', 'EUR', ?, ?)`,
      )
      .run(NOW, NOW)
    sqlite
      .prepare(
        `INSERT INTO transactions (id, user_id, account_id, category_id, destination_account_id, type, date, description, amount_minor, currency, time, declared, accounting_month, external_id, remote_operation, created_at, updated_at, version)
         VALUES ('t-blocked', 'owner', 'broker', NULL, NULL, 'investment', '2026-01-08', 'Sin destino', 1000, 'EUR', NULL, 0, NULL, NULL, NULL, ?, ?, 1)`,
      )
      .run(NOW, NOW)
    sqlite
      .prepare(
        `INSERT INTO investment_trade_details (id, user_id, transaction_id, instrument_id, symbol, side, quantity, price_minor, fee_minor, currency, created_at, updated_at)
         VALUES ('detail-blocked', 'owner', 't-blocked', 'orphan-cat', 'ORPH', 'buy', '1', 1000, 0, 'EUR', ?, ?)`,
      )
      .run(NOW, NOW)

    const plan = buildInstrumentMigrationPlan(sqlite, 'owner')
    expect(plan.blocked).toEqual([expect.objectContaining({ ref: 't-blocked' })])
    expect(() => assertInstrumentMigrationExecutable(plan)).toThrow(/bloqueo/i)
    expect(() => applyInstrumentMigrationPlan(sqlite, 'owner', plan)).toThrow(/bloqueo/i)
  })
})
