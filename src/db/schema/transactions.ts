/** Transactions and their optional investment-trade extension. */

import { check, sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { sql } from 'drizzle-orm'
import {
  idColumn,
  createdAtColumn,
  updatedAtColumn,
  versionColumn,
  moneyMinorColumn,
  currencyColumn,
} from './_helpers'
import { users } from './users'
import { accounts, categories } from './accounts'
import { marketInstruments } from './market'
import type { RemoteOperation } from '../../lib/bitvavo-types'

/**
 * A single ledger movement (income/expense/investment/transfer). Query
 * patterns of the UI (monthly views, per-account statements) drive the
 * two composite indexes below.
 */
export const transactions = sqliteTable(
  'transactions',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    categoryId: text('category_id').references(() => categories.id),
    // Only a saving (ahorro) has one: the cash account the money moves to (ADR 0007).
    destinationAccountId: text('destination_account_id').references(() => accounts.id),
    type: text('type').notNull(),
    date: text('date').notNull(),
    description: text('description'),
    amountMinor: moneyMinorColumn('amount_minor'),
    currency: currencyColumn(),
    // Both belong to the movement, not to the operation: a gasto can also be
    // stamped with an hour, and "declarado" is a flag the user sets on any
    // movement (ADR 0002).
    time: text('time'),
    declared: integer('declared', { mode: 'boolean' }).notNull().default(false),
    // 1-12. The month the movement counts in when the user chose one other than
    // its date's; `null` derives it from `date`.
    accountingMonth: integer('accounting_month'),
    externalId: text('external_id'),
    remoteOperation: text('remote_operation', { mode: 'json' }).$type<RemoteOperation>(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('transactions_user_id_idx').on(table.userId),
    // Dashboard/monthly views: newest-first scan per user.
    index('transactions_user_id_date_idx').on(table.userId, table.date),
    // Per-account statement view.
    index('transactions_user_id_account_id_date_idx').on(table.userId, table.accountId, table.date),
    uniqueIndex('transactions_user_external_idx').on(table.userId, table.externalId),
    // #622: an investment operation always carries its account (the destination).
    check(
      'transactions_investment_destination_check',
      sql`${table.type} <> 'investment' or ${table.destinationAccountId} is not null`,
    ),
  ],
)

/**
 * 1:1 extension of an investment-type transaction with trade-specific
 * fields. `quantity` and `unit_price` are stored as normalized decimal
 * strings (not `REAL`/`INTEGER`): fractional units and sub-cent prices do not
 * fit minimal-unit money amounts. `unit_price` keeps up to 12 decimals via
 * `src/lib/money.ts` (`toUnitPriceDecimal`/`fromUnitPriceDecimal`), while
 * `fee_minor` remains INTEGER cents.
 */
export const investmentTradeDetails = sqliteTable(
  'investment_trade_details',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    transactionId: text('transaction_id')
      .notNull()
      .unique()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    // Every operation points at a catalog instrument (#622): no loose symbol.
    instrumentId: text('instrument_id')
      .notNull()
      .references(() => marketInstruments.id),
    /** `buy`, `sell` or `opening` (the pre-existing holding, amount 0). */
    side: text('side').notNull(),
    quantity: text('quantity').notNull(),
    unitPrice: text('unit_price').notNull(),
    feeMinor: moneyMinorColumn('fee_minor'),
    currency: currencyColumn(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    index('investment_trade_details_user_id_idx').on(table.userId),
    check('investment_trade_details_side_check', sql`${table.side} in ('buy', 'sell', 'opening')`),
  ],
)
