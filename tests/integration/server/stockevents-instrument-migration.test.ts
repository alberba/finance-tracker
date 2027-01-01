import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { migrateLocalDatabase } from '../../../scripts/local-init.mjs'

const NOW = '2026-09-14T08:00:00.000Z'
const MIGRATION = '0020_mapeo_de_stock_events_por_activo.sql'

let sqlite: Database.Database | undefined
let previousDir: string | undefined

afterEach(() => {
  sqlite?.close()
  if (previousDir) rmSync(previousDir, { recursive: true, force: true })
})

/** A user per case: what they own, the tickers they had, and the instrument each ends up with. */
const CASES: Record<
  string,
  {
    owned: [id: string, symbol: string, market: string, type: string | null][]
    tickers: Record<string, string | null>
  }
> = {
  'sin mercado, el único con ese símbolo': {
    owned: [
      ['oro', 'PPFB', '', 'etf'],
      ['plata', 'SSLN', '', null],
    ],
    tickers: { 'PPFB.XETRA': 'oro', 'ssln.lse': 'plata', FONDOS: null, 'ETF PPFB': null },
  },
  'moneda y valor con el mismo símbolo': {
    owned: [
      ['moneda', 'BTC', 'cripto', 'crypto'],
      ['valor', 'BTC', '', 'etf'],
    ],
    tickers: { 'BTC.CRYPTO': 'moneda', 'BTC.XETRA': 'valor' },
  },
  'el ticker exacto gana al que lleva sufijo': {
    owned: [['accion', 'AMZN', '', 'stock']],
    tickers: { AMZN: 'accion', 'AMZN.XETRA': null },
  },
  'el símbolo en dos mercados: decide el mercado': {
    owned: [
      ['xetra', 'XDWH', 'XETRA', 'etf'],
      ['londres', 'XDWH', 'XLON', 'etf'],
    ],
    tickers: { 'XDWH.XETRA': 'xetra', 'XDWH.LSE': null },
  },
  'un solo ticker para el símbolo en dos mercados: es del suyo': {
    owned: [
      ['msci-xetra', 'EUNL', 'XETRA', 'etf'],
      ['msci-otro', 'EUNL', '', 'etf'],
    ],
    tickers: { 'EUNL.XETRA': 'msci-xetra' },
  },
  'un ticker exacto para dos instrumentos': {
    owned: [
      ['iqqi-xetra', 'IQQI', 'XETRA', 'etf'],
      ['iqqi-otro', 'IQQI', '', 'etf'],
    ],
    tickers: { IQQI: null },
  },
  'dos tickers y un mercado que no decide': {
    owned: [['dudoso', 'AGED', '', 'etf']],
    tickers: { 'AGED.MI': null, 'AGED.XETRA': null },
  },
  'dos mapeos que solo difieren en mayúsculas': {
    owned: [['doble', 'CSU', '', 'stock']],
    tickers: { CSU: null, csu: null },
  },
  'el símbolo exacto de otro instrumento no se presta': {
    owned: [
      ['corto', 'VWCE', '', 'etf'],
      ['largo', 'VWCE.MI', '', 'etf'],
    ],
    tickers: { 'VWCE.MI': 'largo' },
  },
  'la letra de una clase de acción no es un sufijo': {
    owned: [['clase', 'BRK', '', 'stock']],
    tickers: { 'BRK.B': null },
  },
  'el instrumento es de otra persona': { owned: [], tickers: { 'PPFB.XETRA': null } },
}

it('cada mapeo que ya había queda con su instrumento solo si no hay duda, y nada más cambia', () => {
  previousDir = mkdtempSync(join(tmpdir(), 'pre-mapeo-por-activo-'))
  const migrationsDir = resolve(process.cwd(), 'migrations')
  for (const file of readdirSync(migrationsDir)) {
    if (file.endsWith('.sql') && file < MIGRATION) {
      copyFileSync(resolve(migrationsDir, file), join(previousDir, file))
    }
  }
  sqlite = new Database(':memory:')
  migrateLocalDatabase(sqlite, previousDir)
  const run = (sql: string, ...values: unknown[]) => sqlite!.prepare(sql).run(...values)
  for (const [user, { owned, tickers }] of Object.entries(CASES)) {
    run(
      'INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)',
      user,
      `${user}@example.test`,
      NOW,
      NOW,
    )
    for (const [id, symbol, market, type] of owned) {
      run(
        `INSERT INTO market_instruments
           (id, symbol, normalized_symbol, market, asset_class, currency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'EUR', ?, ?)`,
        id,
        symbol,
        symbol,
        market,
        type,
        NOW,
        NOW,
      )
      run(
        `INSERT INTO user_instruments (id, user_id, instrument_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        `ficha-${id}`,
        user,
        id,
        NOW,
        NOW,
      )
    }
    for (const ticker of Object.keys(tickers)) {
      run(
        `INSERT INTO stockevents_symbol_mappings
           (id, user_id, stockevents_symbol, sync, watchlist_id, hidden, created_at, updated_at, version)
         VALUES (?, ?, ?, 1, 'lista', 1, ?, ?, 3)`,
        `${user}/${ticker}`,
        user,
        ticker,
        NOW,
        NOW,
      )
    }
  }
  const mappings = 'SELECT * FROM stockevents_symbol_mappings ORDER BY id'
  const before = sqlite.prepare(mappings).all() as { id: string }[]
  const expected = Object.fromEntries(
    Object.entries(CASES).flatMap(([user, { tickers }]) =>
      Object.entries(tickers).map(([ticker, id]) => [`${user}/${ticker}`, id]),
    ),
  )

  migrateLocalDatabase(sqlite)

  expect(sqlite.prepare(mappings).all()).toEqual(
    before.map((row) => ({ ...row, instrument_id: expected[row.id] })),
  )
})
