/**
 * The one read inventory of a user's private collections, shared by the
 * client bootstrap and the JSON backup export.
 *
 * Both serializations differ only in how they present the same rows (the
 * bootstrap calls a movement's operation `tradeDetail`, the export projects it
 * as `operation` — see the transaction entry's `projectExportRow` in the
 * entity registry) and in the metadata each one adds (`revision` and the
 * catalog/quotes-derived `instruments` for bootstrap; `format`/`exportedAt`/
 * `userId` for the export). Keeping the reads here — and the collection list
 * in the entity registry (#619) — means a batching or scope improvement
 * reaches both instead of drifting between them.
 *
 * Pure read: it never writes and opens no transaction, so it promises no
 * snapshot guarantee beyond what the caller already had.
 *
 * The optional year narrows exactly the collections whose registry entry
 * declares a `yearFilter` (movements by their date prefix, budget entries and
 * wealth snapshots by their numeric year). Contributions are never filtered —
 * their allocations are part of the always-full contribution history.
 * Relations are attached only for the rows that survive the year filter: no
 * query ever asks for another year's snapshots or movements. One batch per
 * relation (the entry's `attach` hook) keeps the cost independent of the
 * number of parent rows.
 *
 * `settings`, `twrLiquidityAccounts` and `stockeventsCashMappings` are not
 * sync entities, so they are not in the registry; they travel as explicit
 * extras of both serializations.
 */

import { Effect } from 'effect'
import type { Database, DatabaseError } from '../../db/database'
import * as accountsRepository from '../../db/repositories/accounts'
import * as stockeventsCashMappingsRepository from '../../db/repositories/stockevents-cash-mappings'
import * as userSettingsRepository from '../../db/repositories/user-settings'
import type {
  AccountRow,
  CategoryRow,
  TwrLiquidityAccountRow,
} from '../../db/repositories/accounts'
import type { BudgetEntryRow } from '../../db/repositories/budget-entries'
import type {
  ContributionAllocationRow,
  ContributionRow,
} from '../../db/repositories/contributions'
import type { GoalRow } from '../../db/repositories/goals'
import type { UserInstrumentRow } from '../../db/repositories/market'
import type { PendingMovementRow } from '../../db/repositories/pending-movements'
import type { RecurringRuleRow } from '../../db/repositories/recurring-rules'
import type {
  StockeventsCashMappingRow,
  StockeventsCashSyncEntryRow,
} from '../../db/repositories/stockevents-cash-mappings'
import type { StockeventsSymbolMappingRow } from '../../db/repositories/stockevents-symbol-mappings'
import type { SubscriptionRow } from '../../db/repositories/subscriptions'
import type { InvestmentTradeDetailRow, TransactionRow } from '../../db/repositories/transactions'
import type { UserSettingsRow } from '../../db/repositories/user-settings'
import type { SnapshotBalanceRow, WealthSnapshotRow } from '../../db/repositories/wealth'
import type {
  IntegrationConnectionRow,
  MovementLinkRow,
  ProviderOperationRow,
} from '../../db/repositories/integrations'
import {
  READ_ONLY_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  type ReadOnlyEntityType,
} from './sync/command-schemas'
import { READ_ONLY_ENTITY_REGISTRY, SYNC_ENTITY_REGISTRY } from './sync/entity-registry'

/**
 * Every private collection, with its nested relation already attached in the
 * shape the bootstrap serves. The export maps `tradeDetail` to its own
 * `operation` projection; nothing else about the rows differs between reads.
 */
export interface PrivateDataset {
  settings: UserSettingsRow | null
  accounts: AccountRow[]
  categories: CategoryRow[]
  transactions: Array<TransactionRow & { tradeDetail?: InvestmentTradeDetailRow }>
  subscriptions: SubscriptionRow[]
  recurringRules: RecurringRuleRow[]
  pendingMovements: PendingMovementRow[]
  budgetEntries: BudgetEntryRow[]
  goals: GoalRow[]
  wealthSnapshots: Array<WealthSnapshotRow & { balances: SnapshotBalanceRow[] }>
  contributions: Array<ContributionRow & { allocations: ContributionAllocationRow[] }>
  userInstruments: UserInstrumentRow[]
  twrLiquidityAccounts: TwrLiquidityAccountRow[]
  stockeventsSymbolMappings: StockeventsSymbolMappingRow[]
  stockeventsCashMappings: StockeventsCashMappingRow[]
  stockeventsCashSyncEntries: StockeventsCashSyncEntryRow[]
  /** Server-owned read-only provenance collections (#659): always full. */
  integrationConnections: IntegrationConnectionRow[]
  providerOperations: ProviderOperationRow[]
  movementLinks: MovementLinkRow[]
}

export function readPrivateDataset(
  userId: string,
  options: { year?: number } = {},
): Effect.Effect<PrivateDataset, DatabaseError, Database> {
  return Effect.gen(function* () {
    const year = options.year

    const [
      settings,
      twrLiquidityAccounts,
      stockeventsCashMappings,
      entityCollections,
      readOnlyCollections,
    ] = yield* Effect.all(
      [
        userSettingsRepository.get(userId),
        accountsRepository.listTwrLiquidityAccountsByUser(userId),
        stockeventsCashMappingsRepository.listMappingsByUser(userId),
        Effect.all(
          SYNC_ENTITY_TYPES.map((entityType) =>
            Effect.gen(function* () {
              const entry = SYNC_ENTITY_REGISTRY[entityType]
              const listed = yield* entry.repository.list(userId)
              const rows =
                year === undefined || !entry.yearFilter
                  ? listed
                  : listed.filter((row) =>
                      entry.yearFilter!(row as { date?: unknown; year?: unknown }, year),
                    )
              const attached = entry.attach ? yield* entry.attach(userId, rows) : rows
              return [entry.collection, attached] as const
            }),
          ),
          { concurrency: 'unbounded' },
        ),
        Effect.all(
          READ_ONLY_ENTITY_TYPES.map((entityType: ReadOnlyEntityType) =>
            Effect.gen(function* () {
              const entry = READ_ONLY_ENTITY_REGISTRY[entityType]
              const rows = yield* entry.repository.list(userId)
              return [entry.collection, rows] as const
            }),
          ),
          { concurrency: 'unbounded' },
        ),
      ] as const,
      { concurrency: 'unbounded' },
    )

    return {
      settings: settings ?? null,
      twrLiquidityAccounts,
      stockeventsCashMappings,
      ...Object.fromEntries(entityCollections),
      ...Object.fromEntries(readOnlyCollections),
    } as unknown as PrivateDataset
  })
}
