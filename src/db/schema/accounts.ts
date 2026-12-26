/** Accounts and categories — the core reference tables transactions hang off. */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import {
  idColumn,
  createdAtColumn,
  updatedAtColumn,
  versionColumn,
  moneyMinorColumn,
  currencyColumn,
} from "./_helpers";
import { users } from "./users";

/** A cash/bank/broker/crypto account. */
export const accounts = sqliteTable(
  "accounts",
  {
    id: idColumn(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    currency: currencyColumn(),
    openingBalanceMinor: moneyMinorColumn("opening_balance_minor"),
    /** The year whose January 1st the opening balance is the value at (ADR 0013). */
    openingYear: integer("opening_year").notNull().default(2026),
    isArchived: integer("is_archived").notNull().default(0),
    /** Its value is written by hand each month: the close does not say what it lacks (#703). */
    isManualClose: integer("is_manual_close").notNull().default(0),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index("accounts_user_id_idx").on(table.userId),
  ],
);

/** Income/expense/investment category, per-user. */
export const categories = sqliteTable(
  "categories",
  {
    id: idColumn(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    /** User-chosen emoji override; null falls back to the built-in map. */
    emoji: text("emoji"),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index("categories_user_id_idx").on(table.userId),
    index("categories_user_id_kind_idx").on(table.userId, table.kind),
  ],
);

/**
 * Investment liquidity "account" used by the time-weighted-return (TWR)
 * calculation to represent cash flows in/out of a portfolio without being a
 * spendable bank account.
 */
export const twrLiquidityAccounts = sqliteTable(
  "twr_liquidity_accounts",
  {
    id: idColumn(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    name: text("name").notNull(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index("twr_liquidity_accounts_user_id_idx").on(table.userId),
  ],
);
