/**
 * Deletes every private row of one user, children before parents, so the
 * caller can re-seed (`POST /api/state/reset`) or restore a backup
 * (`POST /api/data/import?mode=replace`) inside the same transaction.
 *
 * One statement per table, never one per row: SQLite is synchronous, so the
 * whole server waits while this runs.
 *
 * `integration_credentials` is left untouched: restoring a backup must not
 * revoke a configured integration, and «Empezar de cero» deletes them itself.
 * Generic integration connections
 * and their provenance (read-only entities) are removed before the accounts
 * and movements they reference, so the FK constraints never reject the wipe.
 */

import { eq } from 'drizzle-orm'
import { lift } from '../database'
import {
  accounts,
  budgetEntries,
  categories,
  contributionAllocations,
  contributions,
  goals,
  integrationConnections,
  investmentTradeDetails,
  movementLinks,
  pendingMovements,
  providerOperations,
  recurringRules,
  snapshotBalances,
  stockeventsCashMappings,
  stockeventsCashSyncEntries,
  stockeventsDeliveries,
  stockeventsSymbolMappings,
  subscriptions,
  transactions,
  twrLiquidityAccounts,
  userInstruments,
  userSettings,
  wealthSnapshots,
} from '../schema'
import type { Db } from './shared'

const PRIVATE_TABLES = [
  contributionAllocations,
  contributions,
  snapshotBalances,
  wealthSnapshots,
  userInstruments,
  stockeventsDeliveries,
  stockeventsSymbolMappings,
  stockeventsCashMappings,
  stockeventsCashSyncEntries,
  pendingMovements,
  recurringRules,
  subscriptions,
  budgetEntries,
  goals,
  movementLinks,
  providerOperations,
  integrationConnections,
  investmentTradeDetails,
  transactions,
  twrLiquidityAccounts,
  accounts,
  categories,
  userSettings,
]

async function wipeUserDataSql(db: Db, userId: string): Promise<void> {
  for (const table of PRIVATE_TABLES) {
    await db.delete(table).where(eq(table.userId, userId))
  }
}

export const wipeUserData = lift(wipeUserDataSql)
