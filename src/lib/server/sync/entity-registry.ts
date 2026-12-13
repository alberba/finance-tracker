/**
 * The server half of the per-entity registry (#619): one entry per sync
 * entity binding its command payload (shared half in `command-schemas.ts`:
 * schema, collection), its Drizzle table and its repository.
 *
 * `fields` is the tie between the two halves: every create-payload field
 * names the column it lands in (`amount` → `amountMinor`), or a nested name
 * for the fields that travel to a child table instead (`operation`,
 * `allocations`, `balances`). It is typed against both the payload type and
 * the table's `$inferSelect`, so dropping a field from the command schema or
 * a column from the table without adjusting the entry is a compile error.
 * A new `SyncEntityType` without an entry here fails the `satisfies` below.
 *
 * Entities with their own logic override the default repository behaviour:
 * `transaction` attaches its `tradeDetail`, `contribution` and
 * `wealthSnapshot` write their nested rows on create/update, and the Stock
 * Events entities upsert/coerce instead of plain CRUD. Bootstrap, export and
 * import walk this registry (see `attach`, `yearFilter`, `projectExportRow`).
 */

import { Effect } from 'effect'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

import { query, type Database, type DatabaseError } from '../../../db/database'
import { assertOwnedReferences } from '../../../db/repositories/shared'
import { fromMinorUnits } from '../../money'
import * as accountsRepository from '../../../db/repositories/accounts'
import * as transactionsRepository from '../../../db/repositories/transactions'
import * as subscriptionsRepository from '../../../db/repositories/subscriptions'
import * as recurringRulesRepository from '../../../db/repositories/recurring-rules'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import * as budgetEntriesRepository from '../../../db/repositories/budget-entries'
import * as goalsRepository from '../../../db/repositories/goals'
import * as contributionsRepository from '../../../db/repositories/contributions'
import * as marketRepository from '../../../db/repositories/market'
import * as wealthRepository from '../../../db/repositories/wealth'
import * as stockeventsSymbolMappingsRepository from '../../../db/repositories/stockevents-symbol-mappings'
import * as stockeventsCashMappingsRepository from '../../../db/repositories/stockevents-cash-mappings'
import {
  accounts,
  budgetEntries,
  categories,
  contributions,
  goals,
  pendingMovements,
  recurringRules,
  stockeventsCashSyncEntries,
  stockeventsSymbolMappings,
  subscriptions,
  transactions,
  userInstruments,
  wealthSnapshots,
} from '../../../db/schema'
import type { EntityCreatePayload, EntityUpdatePayload, SyncEntityType } from './command-schemas'

/** A repository row as the command applier sees it: identity, version and payload fields. */
export interface VersionedEntityRow {
  id: string
  version: number
  [key: string]: unknown
}

type RowEffect<A> = Effect.Effect<A, DatabaseError, Database>

interface EntityEntryBase {
  collection: string
  table: SQLiteTable
  fields: Readonly<Record<string, string>>
  repository: {
    get(userId: string, entityId: string): RowEffect<VersionedEntityRow | undefined>
    list(userId: string): RowEffect<readonly unknown[]>
    create(userId: string, data: never): RowEffect<VersionedEntityRow>
    update(
      userId: string,
      entityId: string,
      patch: never,
      expectedVersion: number,
    ): RowEffect<VersionedEntityRow | undefined>
    remove(userId: string, entityId: string, expectedVersion: number): RowEffect<boolean>
  }
  /** Attaches nested relations (trade detail, balances, allocations) to listed rows, batched. */
  attach?(userId: string, rows: readonly unknown[]): RowEffect<readonly unknown[]>
  /** Whether a listed row belongs to a bootstrap year; absent means always included. */
  yearFilter?(row: { date?: unknown; year?: unknown }, year: number): boolean
  /** Projects a listed row for the JSON backup export; absent means the row travels as-is. */
  projectExportRow?(row: Record<string, unknown>): Record<string, unknown>
}

interface EntityEntry<
  Create,
  Update,
  Table extends SQLiteTable & { $inferSelect: Record<string, unknown> },
  Nested extends string = never,
> {
  collection: string
  table: Table
  fields: {
    [K in keyof Omit<Create, 'id'>]: Extract<keyof Table['$inferSelect'], string> | Nested
  }
  repository: {
    get(userId: string, entityId: string): RowEffect<VersionedEntityRow | undefined>
    list(userId: string): RowEffect<readonly unknown[]>
    create(userId: string, data: Create): RowEffect<VersionedEntityRow>
    update(
      userId: string,
      entityId: string,
      patch: Update,
      expectedVersion: number,
    ): RowEffect<VersionedEntityRow | undefined>
    remove(userId: string, entityId: string, expectedVersion: number): RowEffect<boolean>
  }
  attach?: EntityEntryBase['attach']
  yearFilter?: EntityEntryBase['yearFilter']
  projectExportRow?: EntityEntryBase['projectExportRow']
}

const asRow = (row: unknown): VersionedEntityRow => row as VersionedEntityRow
const asMaybeRow = (row: unknown): VersionedEntityRow | undefined =>
  row as VersionedEntityRow | undefined

function transactionWithTradeDetail(
  userId: string,
  row: VersionedEntityRow,
): RowEffect<VersionedEntityRow> {
  return Effect.gen(function* () {
    const tradeDetail = yield* transactionsRepository.getTradeDetailByTransaction(userId, row.id)
    return { ...row, tradeDetail }
  })
}

export const SYNC_ENTITY_REGISTRY: { [T in SyncEntityType]: EntityEntryBase } = {
  account: {
    collection: 'accounts',
    table: accounts,
    fields: {
      name: 'name',
      kind: 'kind',
      currency: 'currency',
      openingBalance: 'openingBalanceMinor',
      isArchived: 'isArchived',
    },
    repository: {
      get: (userId, id) => Effect.map(accountsRepository.get(userId, id), asMaybeRow),
      list: (userId) => accountsRepository.listByUser(userId),
      create: (userId, data) => Effect.map(accountsRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(accountsRepository.update(userId, id, patch, expectedVersion), asMaybeRow),
      remove: (userId, id, expectedVersion) =>
        accountsRepository.remove(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'account'>,
    EntityUpdatePayload<'account'>,
    typeof accounts
  >,
  category: {
    collection: 'categories',
    table: categories,
    fields: { name: 'name', kind: 'kind', sortOrder: 'sortOrder', emoji: 'emoji' },
    repository: {
      get: (userId, id) => Effect.map(accountsRepository.getCategory(userId, id), asMaybeRow),
      list: (userId) => accountsRepository.listCategoriesByUser(userId),
      create: (userId, data) => Effect.map(accountsRepository.createCategory(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(
          accountsRepository.updateCategory(userId, id, patch, expectedVersion),
          asMaybeRow,
        ),
      remove: (userId, id, expectedVersion) =>
        accountsRepository.removeCategory(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'category'>,
    EntityUpdatePayload<'category'>,
    typeof categories
  >,
  transaction: {
    collection: 'transactions',
    table: transactions,
    fields: {
      accountId: 'accountId',
      categoryId: 'categoryId',
      destinationAccountId: 'destinationAccountId',
      type: 'type',
      date: 'date',
      description: 'description',
      amount: 'amountMinor',
      currency: 'currency',
      time: 'time',
      declared: 'declared',
      accountingMonth: 'accountingMonth',
      operation: 'operation',
    },
    repository: {
      get: (userId, id) =>
        Effect.gen(function* () {
          const row = yield* transactionsRepository.get(userId, id)
          return row ? yield* transactionWithTradeDetail(userId, asRow(row)) : undefined
        }),
      list: (userId) => transactionsRepository.listByUser(userId),
      create: (userId, data) =>
        Effect.gen(function* () {
          const created = yield* transactionsRepository.create(userId, data)
          return yield* transactionWithTradeDetail(userId, asRow(created))
        }),
      update: (userId, id, patch, expectedVersion) =>
        Effect.gen(function* () {
          const row = yield* transactionsRepository.update(userId, id, patch, expectedVersion)
          return row ? yield* transactionWithTradeDetail(userId, asRow(row)) : undefined
        }),
      remove: (userId, id, expectedVersion) =>
        transactionsRepository.remove(userId, id, expectedVersion),
    },
    attach: (userId, rows) =>
      Effect.gen(function* () {
        const tradeDetails = yield* transactionsRepository.listTradeDetailsByTransactions(
          userId,
          rows.map((row) => (row as VersionedEntityRow).id),
        )
        return rows.map((row) => ({
          ...(row as VersionedEntityRow),
          tradeDetail: tradeDetails.get((row as VersionedEntityRow).id),
        }))
      }),
    yearFilter: (row, year) => typeof row.date === 'string' && row.date.startsWith(`${year}-`),
    projectExportRow: (row) => {
      const { tradeDetail, ...rest } = row as Record<string, unknown> & {
        tradeDetail?: {
          instrumentId: unknown
          side: unknown
          quantity: string
          price: unknown
          fee: unknown
        } | null
      }
      return {
        ...rest,
        operation: tradeDetail
          ? {
              instrumentId: tradeDetail.instrumentId,
              side: tradeDetail.side,
              units: Number(tradeDetail.quantity),
              unitPrice: tradeDetail.price,
              fee: tradeDetail.fee,
            }
          : null,
      }
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'transaction'>,
    EntityUpdatePayload<'transaction'>,
    typeof transactions,
    'operation'
  >,
  subscription: {
    collection: 'subscriptions',
    table: subscriptions,
    fields: {
      name: 'name',
      categoryId: 'categoryId',
      accountId: 'accountId',
      amount: 'amountMinor',
      currency: 'currency',
      startDate: 'startDate',
      nextChargeDate: 'nextChargeDate',
      frequency: 'frequency',
      isActive: 'isActive',
    },
    repository: {
      get: (userId, id) => Effect.map(subscriptionsRepository.get(userId, id), asMaybeRow),
      list: (userId) => subscriptionsRepository.listByUser(userId),
      create: (userId, data) => Effect.map(subscriptionsRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(subscriptionsRepository.update(userId, id, patch, expectedVersion), asMaybeRow),
      remove: (userId, id, expectedVersion) =>
        subscriptionsRepository.remove(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'subscription'>,
    EntityUpdatePayload<'subscription'>,
    typeof subscriptions
  >,
  recurringRule: {
    collection: 'recurringRules',
    table: recurringRules,
    fields: {
      name: 'name',
      type: 'type',
      accountId: 'accountId',
      destinationAccountId: 'destinationAccountId',
      categoryId: 'categoryId',
      amount: 'amountMinor',
      currency: 'currency',
      frequency: 'frequency',
      interval: 'interval',
      startDate: 'startDate',
      endDate: 'endDate',
      lastExecutionDate: 'lastExecutionDate',
      nextRunDate: 'nextRunDate',
      symbol: 'symbol',
      side: 'side',
      units: 'units',
      unitPrice: 'unitPriceMinor',
      fee: 'feeMinor',
      time: 'time',
      status: 'status',
    },
    repository: {
      get: (userId, id) => Effect.map(recurringRulesRepository.get(userId, id), asMaybeRow),
      list: (userId) => recurringRulesRepository.listByUser(userId),
      create: (userId, data) => Effect.map(recurringRulesRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(recurringRulesRepository.update(userId, id, patch, expectedVersion), asMaybeRow),
      remove: (userId, id, expectedVersion) =>
        recurringRulesRepository.remove(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'recurringRule'>,
    EntityUpdatePayload<'recurringRule'>,
    typeof recurringRules
  >,
  pendingMovement: {
    collection: 'pendingMovements',
    table: pendingMovements,
    fields: {
      recurringRuleId: 'recurringRuleId',
      accountId: 'accountId',
      destinationAccountId: 'destinationAccountId',
      categoryId: 'categoryId',
      amount: 'amountMinor',
      currency: 'currency',
      dueDate: 'dueDate',
      accountingMonth: 'accountingMonth',
      type: 'type',
      description: 'description',
      symbol: 'symbol',
      side: 'side',
      units: 'units',
      unitPrice: 'unitPriceMinor',
      fee: 'feeMinor',
      time: 'time',
      transactionId: 'transactionId',
      status: 'status',
    },
    repository: {
      get: (userId, id) => Effect.map(pendingMovementsRepository.get(userId, id), asMaybeRow),
      list: (userId) => pendingMovementsRepository.listByUser(userId),
      create: (userId, data) => Effect.map(pendingMovementsRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(
          pendingMovementsRepository.update(userId, id, patch, expectedVersion),
          asMaybeRow,
        ),
      remove: (userId, id, expectedVersion) =>
        pendingMovementsRepository.remove(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'pendingMovement'>,
    EntityUpdatePayload<'pendingMovement'>,
    typeof pendingMovements
  >,
  budgetEntry: {
    collection: 'budgetEntries',
    table: budgetEntries,
    fields: {
      categoryId: 'categoryId',
      year: 'year',
      month: 'month',
      amount: 'amountMinor',
      currency: 'currency',
    },
    repository: {
      get: (userId, id) => Effect.map(budgetEntriesRepository.get(userId, id), asMaybeRow),
      list: (userId) => budgetEntriesRepository.listByUser(userId),
      create: (userId, data) => Effect.map(budgetEntriesRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(budgetEntriesRepository.update(userId, id, patch, expectedVersion), asMaybeRow),
      remove: (userId, id, expectedVersion) =>
        budgetEntriesRepository.remove(userId, id, expectedVersion),
    },
    yearFilter: (row, year) => row.year === year,
  } satisfies EntityEntry<
    EntityCreatePayload<'budgetEntry'>,
    EntityUpdatePayload<'budgetEntry'>,
    typeof budgetEntries
  >,
  goal: {
    collection: 'goals',
    table: goals,
    fields: {
      key: 'key',
      categoryId: 'categoryId',
      name: 'name',
      targetYear: 'targetYear',
      targetMonth: 'targetMonth',
      monthlyAmount: 'monthlyAmountMinor',
      targetAmount: 'targetAmountMinor',
      currency: 'currency',
    },
    repository: {
      get: (userId, id) => Effect.map(goalsRepository.get(userId, id), asMaybeRow),
      list: (userId) => goalsRepository.listByUser(userId),
      create: (userId, data) => Effect.map(goalsRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(goalsRepository.update(userId, id, patch, expectedVersion), asMaybeRow),
      remove: (userId, id, expectedVersion) => goalsRepository.remove(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<EntityCreatePayload<'goal'>, EntityUpdatePayload<'goal'>, typeof goals>,
  contribution: {
    collection: 'contributions',
    table: contributions,
    fields: {
      date: 'date',
      amount: 'amountMinor',
      currency: 'currency',
      portfolioDate: 'portfolioDate',
      portfolioValue: 'portfolioValueMinor',
      flow: 'flowMinor',
      allocations: 'allocations',
    },
    repository: {
      get: (userId, id) => Effect.map(contributionsRepository.get(userId, id), asMaybeRow),
      list: (userId) => contributionsRepository.listByUser(userId),
      create: (userId, data) =>
        Effect.gen(function* () {
          const { allocations, ...input } = data
          const row = yield* contributionsRepository.create(userId, input)
          const allocationRows = allocations?.length
            ? yield* contributionsRepository.replaceAllocations(
                userId,
                row.id,
                allocations.map((allocation) => ({ ...allocation, currency: row.currency })),
              )
            : []
          return { ...row, allocations: allocationRows }
        }),
      update: (userId, id, patch, expectedVersion) =>
        Effect.gen(function* () {
          const { allocations, ...input } = patch
          const row = yield* contributionsRepository.update(userId, id, input, expectedVersion)
          if (!row) return undefined
          const allocationRows = allocations
            ? yield* contributionsRepository.replaceAllocations(
                userId,
                row.id,
                allocations.map((allocation) => ({ ...allocation, currency: row.currency })),
              )
            : yield* contributionsRepository.listAllocationsByContribution(userId, row.id)
          return { ...row, allocations: allocationRows }
        }),
      remove: (userId, id, expectedVersion) =>
        contributionsRepository.remove(userId, id, expectedVersion),
    },
    attach: (userId, rows) =>
      Effect.gen(function* () {
        const allocations = yield* contributionsRepository.listAllocationsByContributions(
          userId,
          rows.map((row) => (row as VersionedEntityRow).id),
        )
        return rows.map((row) => ({
          ...(row as VersionedEntityRow),
          allocations: allocations.get((row as VersionedEntityRow).id) ?? [],
        }))
      }),
  } satisfies EntityEntry<
    EntityCreatePayload<'contribution'>,
    EntityUpdatePayload<'contribution'>,
    typeof contributions,
    'allocations'
  >,
  userInstrument: {
    collection: 'userInstruments',
    table: userInstruments,
    // `instrumentId` is the link's column; the catalog definition fields
    // travel nested — they land on the shared catalog row (#622).
    fields: {
      instrumentId: 'instrumentId',
      symbol: 'symbol',
      market: 'market',
      type: 'type',
      currency: 'currency',
      provider: 'provider',
      quoteSymbol: 'quoteSymbol',
    },
    repository: {
      get: (userId, id) => Effect.map(marketRepository.getUserInstrument(userId, id), asMaybeRow),
      list: (userId) => marketRepository.listUserInstrumentsByUser(userId),
      create: (userId, data) =>
        Effect.map(marketRepository.createUserInstrument(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(
          marketRepository.updateUserInstrument(userId, id, patch, expectedVersion),
          asMaybeRow,
        ),
      remove: (userId, id, expectedVersion) =>
        marketRepository.removeUserInstrument(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'userInstrument'>,
    EntityUpdatePayload<'userInstrument'>,
    typeof userInstruments,
    'symbol' | 'market' | 'type' | 'currency' | 'provider' | 'quoteSymbol'
  >,
  wealthSnapshot: {
    collection: 'wealthSnapshots',
    table: wealthSnapshots,
    fields: {
      snapshotDate: 'snapshotDate',
      year: 'year',
      month: 'month',
      balances: 'balances',
    },
    repository: {
      get: (userId, id) => Effect.map(wealthRepository.get(userId, id), asMaybeRow),
      list: (userId) => wealthRepository.listByUser(userId),
      create: (userId, data) =>
        Effect.gen(function* () {
          const { balances, ...input } = data
          const row = yield* wealthRepository.create(userId, input)
          const balanceRows = balances?.length
            ? yield* wealthRepository.replaceBalances(
                userId,
                row.id,
                balances.map((balance) => ({ ...balance })),
              )
            : []
          return { ...row, balances: balanceRows }
        }),
      update: (userId, id, patch, expectedVersion) =>
        Effect.gen(function* () {
          const { balances, ...input } = patch
          const row = yield* wealthRepository.update(userId, id, input, expectedVersion)
          if (!row) return undefined
          const balanceRows = balances
            ? yield* wealthRepository.replaceBalances(
                userId,
                row.id,
                balances.map((balance) => ({ ...balance })),
              )
            : yield* wealthRepository.listBalancesBySnapshot(userId, row.id)
          return { ...row, balances: balanceRows }
        }),
      remove: (userId, id, expectedVersion) => wealthRepository.remove(userId, id, expectedVersion),
    },
    attach: (userId, rows) =>
      Effect.gen(function* () {
        const balances = yield* wealthRepository.listBalancesBySnapshots(
          userId,
          rows.map((row) => (row as VersionedEntityRow).id),
        )
        return rows.map((row) => ({
          ...(row as VersionedEntityRow),
          balances: balances.get((row as VersionedEntityRow).id) ?? [],
        }))
      }),
    yearFilter: (row, year) => row.year === year,
  } satisfies EntityEntry<
    EntityCreatePayload<'wealthSnapshot'>,
    EntityUpdatePayload<'wealthSnapshot'>,
    typeof wealthSnapshots,
    'balances'
  >,
  stockeventsMapping: {
    collection: 'stockeventsSymbolMappings',
    table: stockeventsSymbolMappings,
    fields: {
      categoryId: 'categoryId',
      stockeventsSymbol: 'stockeventsSymbol',
      sync: 'sync',
      watchlistId: 'watchlistId',
      hidden: 'hidden',
    },
    repository: {
      get: (userId, id) =>
        Effect.map(stockeventsSymbolMappingsRepository.get(userId, id), asMaybeRow),
      list: (userId) => stockeventsSymbolMappingsRepository.listByUser(userId),
      create: (userId, data) =>
        Effect.map(
          stockeventsSymbolMappingsRepository.create(userId, {
            id: typeof data.id === 'string' ? data.id : undefined,
            categoryId: data.categoryId ?? null,
            stockeventsSymbol: String(data.stockeventsSymbol),
            sync: data.sync === true,
            watchlistId:
              typeof data.watchlistId === 'string' && data.watchlistId ? data.watchlistId : null,
            hidden: data.hidden === true,
          }),
          asRow,
        ),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(
          stockeventsSymbolMappingsRepository.update(
            userId,
            id,
            {
              categoryId: patch.categoryId,
              stockeventsSymbol: patch.stockeventsSymbol,
              sync: patch.sync,
              watchlistId: patch.watchlistId,
              hidden: patch.hidden,
            },
            expectedVersion,
          ),
          asMaybeRow,
        ),
      remove: (userId, id, expectedVersion) =>
        stockeventsSymbolMappingsRepository.remove(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'stockeventsMapping'>,
    EntityUpdatePayload<'stockeventsMapping'>,
    typeof stockeventsSymbolMappings
  >,
  stockeventsCashEntry: {
    collection: 'stockeventsCashSyncEntries',
    table: stockeventsCashSyncEntries,
    fields: {
      contributionDate: 'contributionDate',
      accountId: 'accountId',
      watchlistId: 'watchlistId',
      syncedAmount: 'syncedAmountMinor',
      currency: 'currency',
    },
    repository: {
      get: (userId, id) =>
        Effect.gen(function* () {
          const entries = yield* stockeventsCashMappingsRepository.listSyncEntriesByUser(userId)
          return asMaybeRow(entries.find((entry) => entry.id === id))
        }),
      list: (userId) => stockeventsCashMappingsRepository.listSyncEntriesByUser(userId),
      create: (userId, data) =>
        Effect.gen(function* () {
          const accountId =
            typeof data.accountId === 'string' && data.accountId ? data.accountId : null
          if (accountId) {
            yield* query((tx) => assertOwnedReferences(tx, userId, { accountId }))
          }
          const duplicate = yield* stockeventsCashMappingsRepository.findEntry(
            userId,
            String(data.contributionDate),
            accountId,
            String(data.watchlistId),
          )
          if (duplicate) {
            return {
              ...duplicate,
              syncedAmount: fromMinorUnits(duplicate.syncedAmountMinor, duplicate.currency),
            }
          }
          const entry = yield* stockeventsCashMappingsRepository.upsertSyncEntry(userId, {
            id: typeof data.id === 'string' ? data.id : undefined,
            contributionDate: String(data.contributionDate),
            accountId,
            watchlistId: String(data.watchlistId),
            syncedAmount: Number(data.syncedAmount),
            currency: String(data.currency),
          })
          return {
            ...entry,
            syncedAmount: fromMinorUnits(entry.syncedAmountMinor, entry.currency),
          }
        }),
      update: (userId, _id, patch) =>
        Effect.gen(function* () {
          const updated = yield* stockeventsCashMappingsRepository.upsertSyncEntry(userId, {
            contributionDate: String(patch.contributionDate),
            accountId:
              typeof patch.accountId === 'string' && patch.accountId ? patch.accountId : null,
            watchlistId: String(patch.watchlistId),
            syncedAmount: Number(patch.syncedAmount),
            currency: String(patch.currency),
          })
          return {
            ...updated,
            syncedAmount: fromMinorUnits(updated.syncedAmountMinor, updated.currency),
          }
        }),
      remove: (userId, id, expectedVersion) =>
        stockeventsCashMappingsRepository.removeSyncEntry(userId, id, expectedVersion),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'stockeventsCashEntry'>,
    EntityUpdatePayload<'stockeventsCashEntry'>,
    typeof stockeventsCashSyncEntries
  >,
} satisfies Record<SyncEntityType, EntityEntryBase>

function entryFor(entityType: SyncEntityType): EntityEntryBase {
  return SYNC_ENTITY_REGISTRY[entityType]
}

/** The current row for one entity, with its nested relation attached where the entity has one. */
export function loadEntity(
  userId: string,
  entityType: SyncEntityType,
  entityId: string,
): RowEffect<VersionedEntityRow | undefined> {
  return entryFor(entityType).repository.get(userId, entityId)
}

export function createEntity(
  userId: string,
  entityType: SyncEntityType,
  data: unknown,
): RowEffect<VersionedEntityRow> {
  return entryFor(entityType).repository.create(userId, data as never)
}

export function updateEntity(
  userId: string,
  entityType: SyncEntityType,
  entityId: string,
  patch: unknown,
  expectedVersion: number,
): RowEffect<VersionedEntityRow | undefined> {
  return entryFor(entityType).repository.update(userId, entityId, patch as never, expectedVersion)
}

export function removeEntity(
  userId: string,
  entityType: SyncEntityType,
  entityId: string,
  expectedVersion: number,
): RowEffect<boolean> {
  return entryFor(entityType).repository.remove(userId, entityId, expectedVersion)
}
