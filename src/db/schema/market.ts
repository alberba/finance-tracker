/**
 * Market data (#622, ADR 0012). `marketInstruments` is the shared catalog:
 * an instrument's identity is its visible `symbol` + `market` (crypto uses
 * the `cripto` market), unique in the catalog; `provider` and
 * `quoteSymbol` are only its price source — kept once here, nullable when
 * the instrument has none. `userInstruments` is the per-user tracking link
 * to a catalog row and carries nothing else: no copy of the catalog data,
 * no fixed account, no opening/manual units.
 */

import { sqliteTable, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import {
  idColumn,
  createdAtColumn,
  updatedAtColumn,
  versionColumn,
  currencyColumn,
} from './_helpers'
import { users } from './users'

/** Global catalog of instruments, unique by (visible symbol, market). */
export const marketInstruments = sqliteTable(
  'market_instruments',
  {
    id: idColumn(),
    symbol: text('symbol').notNull(),
    /** Uppercased/trimmed visible `symbol`; with `market` it is the catalog identity. */
    normalizedSymbol: text('normalized_symbol').notNull(),
    market: text('market').notNull().default(''),
    /** Price source (e.g. `yahoo`); null when the instrument has none. */
    provider: text('provider'),
    /** Provider ticker (e.g. `XDWH.DE`, `BTC-EUR`); null when the visible symbol is the ticker. */
    quoteSymbol: text('quote_symbol'),
    name: text('name'),
    assetClass: text('asset_class'),
    currency: currencyColumn(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    uniqueIndex('market_instruments_symbol_market_idx').on(table.normalizedSymbol, table.market),
    index('market_instruments_normalized_symbol_idx').on(table.normalizedSymbol),
  ],
)

/** A user's tracking link to a catalog instrument: identity only, no data of its own. */
export const userInstruments = sqliteTable(
  'user_instruments',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    instrumentId: text('instrument_id')
      .notNull()
      .references(() => marketInstruments.id),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('user_instruments_user_id_idx').on(table.userId),
    uniqueIndex('user_instruments_user_id_instrument_id_idx').on(table.userId, table.instrumentId),
  ],
)
