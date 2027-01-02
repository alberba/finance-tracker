/**
 * Identity tables (provisioning logic lives elsewhere).
 *
 * `users` and `user_settings` are the only tables in this file without a
 * `userId` FK column pointing at *another* table — `users.id` IS the user
 * identity, and `userSettings` FKs to it 1:1. Every other table carries
 * an explicit `user_id` FK, by design.
 */

import { sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { DashboardLayoutPreference } from '../../lib/dashboard-layout'
import type { InvestmentGrouping } from '../../domain/investment/grouping-preference'
import { idColumn, createdAtColumn, updatedAtColumn, versionColumn } from './_helpers'

/** A financial account holder. */
export const users = sqliteTable('users', {
  id: idColumn(),
  email: text('email').notNull().unique(),
  displayName: text('display_name'),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
})

/**
 * External identity linked to a `users` row. First use by an unseen
 * `(provider, subject)` pair creates both rows transactionally.
 */
export const userIdentities = sqliteTable(
  'user_identities',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    email: text('email'),
    createdAt: createdAtColumn(),
  },
  (table) => [
    index('user_identities_user_id_idx').on(table.userId),
    uniqueIndex('user_identities_provider_subject_idx').on(table.provider, table.subject),
  ],
)

/** Per-user preferences (currency, locale, theme). One row per user. */
export const userSettings = sqliteTable(
  'user_settings',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .unique()
      .references(() => users.id),
    currency: text('currency').notNull().default('EUR'),
    locale: text('locale'),
    theme: text('theme'),
    dashboardLayout: text('dashboard_layout', { mode: 'json' }).$type<DashboardLayoutPreference>(),
    /** How the cover of Inversión groups its positions (#562); null is by account. */
    investmentGrouping: text('investment_grouping').$type<InvestmentGrouping>(),
    stockeventsEnabled: integer('stockevents_enabled').notNull().default(0),
    stockeventsTradesToCash: integer('stockevents_trades_to_cash').notNull().default(0),
    /** The server also sends the trades it imports from a provider. */
    stockeventsImportedTrades: integer('stockevents_imported_trades').notNull().default(0),
    /** When that was last turned on: what was executed before is not sent. Set by the server. */
    stockeventsImportedSince: text('stockevents_imported_since'),
    onboardingPresented: integer('onboarding_presented').notNull().default(0),
    onboardingDismissed: integer('onboarding_dismissed').notNull().default(0),
    onboardingCompleted: integer('onboarding_completed').notNull().default(0),
    /** The setup wizard's step to resume at (0 «Cómo empiezas» … 6 «Listo»). */
    onboardingStep: integer('onboarding_step').notNull().default(0),
    /** The guided tour (#527), seen or skipped, one flag per frame. */
    tourDesktopSeen: integer('tour_desktop_seen').notNull().default(0),
    tourMobileSeen: integer('tour_mobile_seen').notNull().default(0),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [index('user_settings_user_id_idx').on(table.userId)],
)
