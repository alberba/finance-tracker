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
 * Each entry also carries its fixed contract example (#621) — `example` —
 * driven by `tests/integration/server/round-trip/entity-contract.test.ts`.
 *
 * Entities with their own logic override the default repository behaviour:
 * `transaction` attaches its `tradeDetail`, `contribution` and
 * `wealthSnapshot` write their nested rows on create/update, and the Stock
 * Events entities upsert/coerce instead of plain CRUD. Bootstrap, export and
 * import walk this registry (see `attach`, `yearFilter`, `projectExportRow`).
 *
 * `backup` is the inverse of `projectExportRow` (#630): it decodes one row of
 * the JSON backup into its repository's create input and restores it. The
 * decoder must name every field of that input (`AllFields`), so a field the
 * repository gains and the backup forgets is a compile error; the contract
 * example also travels export → import → export.
 */

import { Effect, Option } from 'effect'
import type { SQLiteTable } from 'drizzle-orm/sqlite-core'

import { query, type Database, type DatabaseError } from '../../../db/database'
import type { VersionedTable } from '../../../db/repositories/row-identity'
import { assertOwnedReferences } from '../../../db/repositories/shared'
import { fromMinorUnits, toCanonicalDecimal } from '../../money'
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
import * as integrationsRepository from '../../../db/repositories/integrations'
import {
  accounts,
  budgetEntries,
  categories,
  contributions,
  goals,
  integrationConnections,
  movementLinks,
  pendingMovements,
  providerOperations,
  recurringRules,
  stockeventsCashSyncEntries,
  stockeventsSymbolMappings,
  subscriptions,
  transactions,
  userInstruments,
  wealthSnapshots,
} from '../../../db/schema'
import type {
  EntityCreatePayload,
  EntityUpdatePayload,
  ReadOnlyEntityType,
  SyncEntityType,
} from './command-schemas'
import { decodeCloseParts } from './command-schemas'
import type {
  IntegrationSyncStatus,
  MovementLinkRole,
  ProviderOperationCompatibility,
  ProviderOperationSide,
} from '../../integration-types'
import { nestOperation, type FlatOperation } from '../../operation'
import { applyBalanceChanges, keepParts, type CloseParts } from '../../wealth-snapshots'
import { asMonth } from '../../month'
import { isValidISODate, monthFromISO } from '../../../scripts/utils'
import { isTrade } from '../../../domain/transactions/movement-types'
import type { CreateAccountInput, CreateCategoryInput } from '../../../db/repositories/accounts'
import type { CreateTransactionInput } from '../../../db/repositories/transactions'
import type { CreateSubscriptionInput } from '../../../db/repositories/subscriptions'
import type { CreateRecurringRuleInput } from '../../../db/repositories/recurring-rules'
import type { CreatePendingMovementInput } from '../../../db/repositories/pending-movements'
import type { CreateBudgetEntryInput } from '../../../db/repositories/budget-entries'
import type { CreateGoalInput } from '../../../db/repositories/goals'
import type {
  CreateContributionAllocationInput,
  CreateContributionInput,
} from '../../../db/repositories/contributions'
import type { CreateUserInstrumentInput } from '../../../db/repositories/market'
import type {
  CreateSnapshotBalanceInput,
  CreateWealthSnapshotInput,
} from '../../../db/repositories/wealth'
import type { CreateStockeventsSymbolMappingInput } from '../../../db/repositories/stockevents-symbol-mappings'
import type { UpsertCashSyncEntryInput } from '../../../db/repositories/stockevents-cash-mappings'
import type {
  CreateIntegrationConnectionInput,
  CreateMovementLinkInput,
  CreateProviderOperationInput,
} from '../../../db/repositories/integrations'
import {
  asRows,
  decodeBackupInstrumentId,
  decodeBackupOperation,
  hasUsableValues,
  instrumentTypeOf,
  isFlagSet,
  isObject,
  numberOr,
  optionalNumber,
  optionalString,
  pastInstant,
  stringOr,
  type AllFields,
  type BackupRefs,
  type BackupRow,
} from './backup-row'

/** A repository row as the command applier sees it: identity, version and payload fields. */
export interface VersionedEntityRow {
  id: string
  version: number
  [key: string]: unknown
}

type RowEffect<A> = Effect.Effect<A, DatabaseError, Database>

/**
 * The fixed contract example of an entry (#621): one create payload whose
 * every field carries a distinctive value, the server row it must produce
 * in the bootstrap, and the fragment it must land as in the projected
 * `State` — and the same trio for the `update` payload, so a field that
 * only travels on update cannot be lost silently either.
 * `tests/integration/server/round-trip/entity-contract.test.ts` drives each
 * example Comando → aplicar → bootstrap → decodificación → `State`.
 * Registry entries cannot omit it: `EntityEntry` requires it per entity.
 */
export interface EntityContractExample<Create, Update> {
  command: Create
  bootstrap: Record<string, unknown>
  state: Record<string, unknown>
  update: {
    command: Update
    bootstrap: Record<string, unknown>
    state: Record<string, unknown>
  }
}

/**
 * How an entry's rows come back from the JSON backup (#630). `decode` turns
 * a backup row into the repository's create input — `null` skips the row,
 * when a reference it needs did not import — and `restore` writes it. The
 * decoded `id` is always `undefined`: the import decides which row keeps its id
 * and remaps the references to it (see `restoreBackup` in `data-backup.ts`).
 */
export interface BackupCodec<Input> {
  decode(row: BackupRow, refs: BackupRefs): RowEffect<AllFields<Input> | null>
  restore(userId: string, input: Input, refs: BackupRefs): RowEffect<{ id: string }>
  /** Writes every row of the collection in few statements, for one with thousands of rows. */
  restoreMany?(userId: string, inputs: readonly Input[]): RowEffect<readonly { id: string }[]>
}

/** A contribution restores with its allocations; each names its account. */
type ContributionBackupInput = CreateContributionInput & {
  allocations: AllFields<Omit<CreateContributionAllocationInput, 'contributionId'>>[]
}

/** A wealth snapshot restores with its balances; each names its account. */
type WealthSnapshotBackupInput = CreateWealthSnapshotInput & {
  balances: AllFields<Omit<CreateSnapshotBalanceInput, 'snapshotId'>>[]
}

/** A dependent row a removal also changes or deletes (#656). */
export interface RemovalChange {
  entityType: SyncEntityType
  entityId: string
}

interface EntityEntryBase {
  collection: string
  table: VersionedTable
  fields: Readonly<Record<string, string>>
  example: {
    command: Record<string, unknown>
    bootstrap: Record<string, unknown>
    state: Record<string, unknown>
    update: {
      command: Record<string, unknown>
      bootstrap: Record<string, unknown>
      state: Record<string, unknown>
    }
  }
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
  /**
   * Dependent rows the removal touches, named before it: the applier reads each
   * one again afterwards and publishes it as it was left.
   */
  removalChanges?(userId: string, entityId: string): RowEffect<readonly RemovalChange[]>
  /**
   * The canonical row a create collides with by a natural key before the
   * write (#657): a duplicate create resolves to it as a noop instead of
   * inserting, emitting a second change or hitting the unique index.
   */
  findCreateDuplicate?(userId: string, data: unknown): RowEffect<VersionedEntityRow | undefined>
  /**
   * The row that already is the entity a create describes, by its natural key: the create is
   * applied to it as an edit, so the last one to arrive wins.
   */
  findSameEntity?(userId: string, data: unknown): RowEffect<VersionedEntityRow | undefined>
  /** The edit that create amounts to; absent means its editable fields as they are. */
  editOfCreate?(patch: Record<string, unknown>): Record<string, unknown>
  /** What the person reads when an edit lands on another row's unique key; absent means a generic one. */
  updateDuplicateMessage?: string
  /** Attaches nested relations (trade detail, balances, allocations) to listed rows, batched. */
  attach?(userId: string, rows: readonly unknown[]): RowEffect<readonly unknown[]>
  /** Whether a listed row belongs to a bootstrap year; absent means always included. */
  yearFilter?(row: { date?: unknown; year?: unknown }, year: number): boolean
  /** Projects a listed row for the JSON backup export; absent means the row travels as-is. */
  projectExportRow?(row: Record<string, unknown>): Record<string, unknown>
  backup: {
    decode(row: BackupRow, refs: BackupRefs): RowEffect<unknown>
    restore(userId: string, input: never, refs: BackupRefs): RowEffect<{ id: string }>
    restoreMany?(userId: string, inputs: readonly never[]): RowEffect<readonly { id: string }[]>
  }
}

interface EntityEntry<
  Create,
  Update,
  Table extends SQLiteTable & { $inferSelect: Record<string, unknown> },
  Backup,
  Nested extends string = never,
> {
  collection: string
  table: Table
  fields: {
    [K in keyof Omit<Create, 'id'>]: Extract<keyof Table['$inferSelect'], string> | Nested
  }
  example: EntityContractExample<Create, Update>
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
  removalChanges?: EntityEntryBase['removalChanges']
  findCreateDuplicate?: EntityEntryBase['findCreateDuplicate']
  findSameEntity?: EntityEntryBase['findSameEntity']
  editOfCreate?: EntityEntryBase['editOfCreate']
  updateDuplicateMessage?: string
  attach?: EntityEntryBase['attach']
  yearFilter?: EntityEntryBase['yearFilter']
  projectExportRow?: EntityEntryBase['projectExportRow']
  backup: BackupCodec<Backup>
}

/** What a close held, with the instruments' ids in this database. */
function partsFromBackup(value: unknown, refs: BackupRefs): CloseParts | null {
  const parts = Option.getOrNull(decodeCloseParts(value))
  if (!parts) return null
  const withIdsHere = <T>(byInstrument: Readonly<Record<string, T>>): Record<string, T> =>
    Object.fromEntries(
      Object.entries(byInstrument).map(([id, held]) => [refs.instruments.get(id) ?? id, held]),
    )
  return {
    ...parts,
    holdings: withIdsHere(parts.holdings),
    ...(parts.before ? { before: withIdsHere(parts.before) } : {}),
  }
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
      openingYear: 'openingYear',
      isArchived: 'isArchived',
      isManualClose: 'isManualClose',
    },
    example: {
      command: {
        id: 'contract-account',
        name: 'Cuenta contrato',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 1234.56,
        openingYear: 2024,
        isArchived: true,
        isManualClose: true,
      },
      bootstrap: {
        id: 'contract-account',
        name: 'Cuenta contrato',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 1234.56,
        openingYear: 2024,
        isArchived: true,
        isManualClose: true,
      },
      state: {
        id: 'contract-account',
        name: 'Cuenta contrato',
        kind: 'cash',
        openingBalance: 1234.56,
        openingYear: 2024,
        archived: true,
        manualClose: true,
      },
      update: {
        command: {
          name: 'Cuenta contrato editada',
          kind: 'investment',
          currency: 'USD',
          openingBalance: 4321.09,
          openingYear: 2023,
          isArchived: false,
          isManualClose: false,
        },
        bootstrap: {
          id: 'contract-account',
          name: 'Cuenta contrato editada',
          kind: 'investment',
          currency: 'USD',
          openingBalance: 4321.09,
          openingYear: 2023,
          isArchived: false,
          isManualClose: false,
        },
        state: {
          id: 'contract-account',
          name: 'Cuenta contrato editada',
          kind: 'investment',
          openingBalance: 4321.09,
          openingYear: 2023,
        },
      },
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
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => ({
          id: undefined,
          name: stringOr(row.name, ''),
          kind: stringOr(row.kind, ''),
          currency: stringOr(row.currency, 'EUR'),
          openingBalance: numberOr(row.openingBalance, 0),
          openingYear: numberOr(row.openingYear, refs.year),
          isArchived: Boolean(row.isArchived),
          isManualClose: Boolean(row.isManualClose),
        })),
      restore: (userId, input) => accountsRepository.create(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'account'>,
    EntityUpdatePayload<'account'>,
    typeof accounts,
    CreateAccountInput
  >,
  category: {
    collection: 'categories',
    table: categories,
    fields: { name: 'name', kind: 'kind', sortOrder: 'sortOrder', emoji: 'emoji' },
    example: {
      command: {
        id: 'contract-category',
        name: 'Categoría contrato',
        kind: 'expense',
        sortOrder: 7,
        emoji: '🎮',
      },
      bootstrap: {
        id: 'contract-category',
        name: 'Categoría contrato',
        kind: 'expense',
        sortOrder: 7,
        emoji: '🎮',
      },
      state: {
        id: 'contract-category',
        name: 'Categoría contrato',
        kind: 'expense',
        sortOrder: 7,
        emoji: '🎮',
      },
      update: {
        command: {
          name: 'Categoría contrato editada',
          kind: 'income',
          sortOrder: 11,
          emoji: '🚀',
        },
        bootstrap: {
          id: 'contract-category',
          name: 'Categoría contrato editada',
          kind: 'income',
          sortOrder: 11,
          emoji: '🚀',
        },
        state: {
          id: 'contract-category',
          name: 'Categoría contrato editada',
          kind: 'income',
          sortOrder: 11,
          emoji: '🚀',
        },
      },
    },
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
    backup: {
      decode: (row) =>
        Effect.sync(() => ({
          id: undefined,
          name: stringOr(row.name, ''),
          kind: stringOr(row.kind, ''),
          sortOrder: numberOr(row.sortOrder, 0),
          emoji: optionalString(row.emoji),
        })),
      restore: (userId, input) => accountsRepository.createCategory(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'category'>,
    EntityUpdatePayload<'category'>,
    typeof categories,
    CreateCategoryInput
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
      subscriptionId: 'subscriptionId',
      subscriptionChargeDate: 'subscriptionChargeDate',
      notImported: 'notImported',
      operation: 'operation',
    },
    example: {
      command: {
        id: 'contract-transaction',
        accountId: 'contract-seed-cash',
        categoryId: 'contract-seed-investment-category',
        destinationAccountId: 'contract-seed-investment',
        type: 'investment',
        date: '2026-03-15',
        description: 'Movimiento contrato',
        amount: -987.65,
        currency: 'USD',
        time: '10:30',
        declared: true,
        accountingMonth: 5,
        subscriptionId: 'contract-seed-subscription',
        subscriptionChargeDate: '2026-03-14',
        notImported: true,
        operation: {
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 10,
          unitPrice: 0.00001234,
          fee: 1.2,
          exchange: { currency: 'GBP', rate: 1.268412345678, shownIn: 'operation' },
        },
      },
      bootstrap: {
        id: 'contract-transaction',
        accountId: 'contract-seed-cash',
        categoryId: 'contract-seed-investment-category',
        destinationAccountId: 'contract-seed-investment',
        type: 'investment',
        date: '2026-03-15',
        description: 'Movimiento contrato',
        amount: -987.65,
        currency: 'USD',
        time: '10:30',
        declared: true,
        accountingMonth: 5,
        subscriptionId: 'contract-seed-subscription',
        subscriptionChargeDate: '2026-03-14',
        notImported: true,
        tradeDetail: {
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 10,
          unitPrice: 0.00001234,
          fee: 1.2,
          exchange: { currency: 'GBP', rate: 1.268412345678, shownIn: 'operation' },
          currency: 'GBP',
        },
      },
      state: {
        id: 'contract-transaction',
        accountId: 'contract-seed-cash',
        categoryId: 'contract-seed-investment-category',
        destinationAccountId: 'contract-seed-investment',
        type: 'investment',
        date: '2026-03-15',
        description: 'Movimiento contrato',
        amount: -987.65,
        movementCurrency: 'USD',
        time: '10:30',
        declared: true,
        month: 5,
        subscriptionId: 'contract-seed-subscription',
        subscriptionChargeDate: '2026-03-14',
        notImported: true,
        symbol: 'VWCE',
        instrumentId: 'contract-catalog-instrument',
        side: 'buy',
        units: 10,
        unitPrice: 0.00001234,
        fee: 1.2,
        exchange: { currency: 'GBP', rate: 1.268412345678, shownIn: 'operation' },
      },
      update: {
        command: {
          accountId: 'contract-seed-cash-2',
          categoryId: 'contract-seed-investment-category',
          destinationAccountId: 'contract-seed-investment',
          type: 'investment',
          date: '2026-04-20',
          description: 'Movimiento contrato editado',
          amount: -555.55,
          currency: 'USD',
          time: '12:45',
          declared: false,
          accountingMonth: 7,
          operation: {
            instrumentId: 'contract-catalog-instrument',
            side: 'sell',
            units: 3,
            unitPrice: 0.00009876,
            fee: 0.5,
            exchange: { currency: 'CHF', rate: 1.1301, shownIn: 'base' },
          },
        },
        bootstrap: {
          id: 'contract-transaction',
          accountId: 'contract-seed-cash-2',
          categoryId: 'contract-seed-investment-category',
          destinationAccountId: 'contract-seed-investment',
          type: 'investment',
          date: '2026-04-20',
          description: 'Movimiento contrato editado',
          amount: -555.55,
          currency: 'USD',
          time: '12:45',
          declared: false,
          accountingMonth: 7,
          subscriptionId: 'contract-seed-subscription',
          subscriptionChargeDate: '2026-03-14',
          notImported: true,
          tradeDetail: {
            instrumentId: 'contract-catalog-instrument',
            side: 'sell',
            units: 3,
            unitPrice: 0.00009876,
            fee: 0.5,
            exchange: { currency: 'CHF', rate: 1.1301, shownIn: 'base' },
            currency: 'CHF',
          },
        },
        state: {
          id: 'contract-transaction',
          accountId: 'contract-seed-cash-2',
          categoryId: 'contract-seed-investment-category',
          destinationAccountId: 'contract-seed-investment',
          type: 'investment',
          date: '2026-04-20',
          description: 'Movimiento contrato editado',
          amount: -555.55,
          movementCurrency: 'USD',
          time: '12:45',
          declared: false,
          month: 7,
          subscriptionId: 'contract-seed-subscription',
          subscriptionChargeDate: '2026-03-14',
          notImported: true,
          symbol: 'VWCE',
          instrumentId: 'contract-catalog-instrument',
          side: 'sell',
          units: 3,
          unitPrice: 0.00009876,
          fee: 0.5,
          exchange: { currency: 'CHF', rate: 1.1301, shownIn: 'base' },
        },
      },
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
    // A subscription charge is its subscription and its date: a second create of
    // the same one resolves to the movement already stored, edited or not.
    findCreateDuplicate: (userId, data) =>
      Effect.gen(function* () {
        const { subscriptionId, subscriptionChargeDate } = data as CreateTransactionInput
        if (!subscriptionId || !subscriptionChargeDate) return undefined
        const row = yield* transactionsRepository.findBySubscriptionCharge(
          userId,
          subscriptionId,
          subscriptionChargeDate,
        )
        return row ? yield* transactionWithTradeDetail(userId, asRow(row)) : undefined
      }),
    // Deleting a movement reopens (or cancels) the occurrence it fulfilled (#656).
    removalChanges: (userId, transactionId) =>
      Effect.map(pendingMovementsRepository.findByTransaction(userId, transactionId), (row) =>
        row ? [{ entityType: 'pendingMovement', entityId: row.id }] : [],
      ),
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
        tradeDetail?: (FlatOperation & { currency?: string }) | null
      }
      // The backup's `operation` nests through the Operation module (#623).
      return {
        ...rest,
        operation: tradeDetail ? (nestOperation(tradeDetail) ?? null) : null,
      }
    },
    backup: {
      decode: (row, refs) =>
        Effect.gen(function* () {
          const accountId = refs.id('account', row.accountId)
          const categoryId = refs.optionalId('category', row.categoryId)
          const destinationAccountId = refs.optionalId('account', row.destinationAccountId)
          if (!accountId || categoryId === undefined || destinationAccountId === undefined) {
            return null
          }
          // Without its subscription in the backup nothing can charge it again.
          const subscriptionId = refs.id('subscription', row.subscriptionId) ?? null
          const type = stringOr(row.type, '')
          const operation = yield* decodeBackupOperation(row.operation, refs)
          // #622: an investment without an operation (or its instrument) cannot be created.
          if (isTrade(type) && !operation) return null
          return {
            id: undefined,
            accountId,
            categoryId,
            destinationAccountId,
            type,
            date: stringOr(row.date, ''),
            description: optionalString(row.description),
            amount: numberOr(row.amount, 0),
            currency: stringOr(row.currency, 'EUR'),
            time: optionalString(row.time),
            declared: Boolean(row.declared),
            accountingMonth: asMonth(row.accountingMonth),
            subscriptionId,
            subscriptionChargeDate: subscriptionId
              ? optionalString(row.subscriptionChargeDate)
              : null,
            // A backup from before the field: as the migration did, what was there is not asked about.
            notImported: row.notImported === undefined ? isTrade(type) : isFlagSet(row.notImported),
            operation,
          }
        }),
      restore: (userId, input) => transactionsRepository.create(userId, input),
      restoreMany: (userId, inputs) => transactionsRepository.createMany(userId, inputs),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'transaction'>,
    EntityUpdatePayload<'transaction'>,
    typeof transactions,
    CreateTransactionInput,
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
    example: {
      command: {
        id: 'contract-subscription',
        name: 'Suscripción contrato',
        categoryId: 'contract-seed-expense-category',
        accountId: 'contract-seed-cash',
        amount: 13.99,
        currency: 'EUR',
        startDate: '2026-01-12',
        nextChargeDate: '2026-02-12',
        frequency: 'monthly',
        isActive: true,
      },
      bootstrap: {
        id: 'contract-subscription',
        name: 'Suscripción contrato',
        categoryId: 'contract-seed-expense-category',
        accountId: 'contract-seed-cash',
        amount: 13.99,
        currency: 'EUR',
        startDate: '2026-01-12',
        nextChargeDate: '2026-02-12',
        frequency: 'monthly',
        isActive: true,
      },
      state: {
        id: 'contract-subscription',
        name: 'Suscripción contrato',
        categoryId: 'contract-seed-expense-category',
        accountId: 'contract-seed-cash',
        amount: 13.99,
        startDate: '2026-01-12',
        nextChargeDate: '2026-02-12',
        frequency: 'monthly',
        active: true,
      },
      update: {
        command: {
          name: 'Suscripción contrato editada',
          categoryId: 'contract-seed-expense-category',
          accountId: 'contract-seed-cash-2',
          amount: 21.5,
          currency: 'USD',
          startDate: '2026-02-01',
          nextChargeDate: '2026-03-01',
          frequency: 'quarterly',
          isActive: false,
        },
        bootstrap: {
          id: 'contract-subscription',
          name: 'Suscripción contrato editada',
          categoryId: 'contract-seed-expense-category',
          accountId: 'contract-seed-cash-2',
          amount: 21.5,
          currency: 'USD',
          startDate: '2026-02-01',
          nextChargeDate: '2026-03-01',
          frequency: 'quarterly',
          isActive: false,
        },
        state: {
          id: 'contract-subscription',
          name: 'Suscripción contrato editada',
          categoryId: 'contract-seed-expense-category',
          accountId: 'contract-seed-cash-2',
          amount: 21.5,
          startDate: '2026-02-01',
          nextChargeDate: '2026-03-01',
          frequency: 'quarterly',
          active: false,
        },
      },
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
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const accountId = refs.optionalId('account', row.accountId)
          const categoryId = refs.optionalId('category', row.categoryId)
          if (accountId === undefined || categoryId === undefined) return null
          return {
            id: undefined,
            name: stringOr(row.name, ''),
            accountId,
            categoryId,
            amount: numberOr(row.amount, 0),
            currency: stringOr(row.currency, 'EUR'),
            // Older backups leave it out, and the day it was created stands for it.
            startDate:
              optionalString(row.startDate) || (pastInstant(row.createdAt)?.slice(0, 10) ?? null),
            nextChargeDate: optionalString(row.nextChargeDate),
            frequency: stringOr(row.frequency, 'monthly'),
            isActive: row.isActive === undefined ? true : Boolean(row.isActive),
          }
        }),
      restore: (userId, input) => subscriptionsRepository.create(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'subscription'>,
    EntityUpdatePayload<'subscription'>,
    typeof subscriptions,
    CreateSubscriptionInput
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
      instrumentId: 'instrumentId',
      side: 'side',
      units: 'units',
      unitPrice: 'unitPrice',
      fee: 'feeMinor',
      time: 'time',
      status: 'status',
    },
    // An investment rule: the only type that carries an operation and an
    // investment destination. Every field is set so dropping any of them
    // fails this entity's contract.
    example: {
      command: {
        id: 'contract-rule',
        name: 'Regla contrato',
        type: 'investment',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-investment',
        categoryId: 'contract-seed-investment-category',
        amount: 200.25,
        currency: 'EUR',
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        lastExecutionDate: '2026-02-01',
        nextRunDate: '2026-03-01',
        instrumentId: 'contract-catalog-instrument',
        side: 'buy',
        units: 1.5,
        unitPrice: 0.00001234,
        fee: 0.5,
        time: '09:00',
        status: 'active',
      },
      bootstrap: {
        id: 'contract-rule',
        name: 'Regla contrato',
        type: 'investment',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-investment',
        categoryId: 'contract-seed-investment-category',
        amount: 200.25,
        currency: 'EUR',
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        lastExecutionDate: '2026-02-01',
        nextRunDate: '2026-03-01',
        instrumentId: 'contract-catalog-instrument',
        side: 'buy',
        units: 1.5,
        unitPrice: 0.00001234,
        fee: 0.5,
        time: '09:00',
        status: 'active',
      },
      state: {
        id: 'contract-rule',
        description: 'Regla contrato',
        type: 'investment',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-investment',
        categoryId: 'contract-seed-investment-category',
        amount: 200.25,
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        lastExecutionDate: '2026-02-01',
        nextOccurrenceDate: '2026-03-01',
        instrumentId: 'contract-catalog-instrument',
        side: 'buy',
        units: 1.5,
        unitPrice: 0.00001234,
        fee: 0.5,
        time: '09:00',
        active: true,
      },
      update: {
        command: {
          name: 'Regla contrato editada',
          type: 'investment',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-investment',
          categoryId: 'contract-seed-investment-category',
          amount: 300.75,
          currency: 'USD',
          frequency: 'weekly',
          interval: 3,
          startDate: '2026-02-01',
          endDate: '2027-01-31',
          lastExecutionDate: '2026-03-01',
          nextRunDate: '2026-04-01',
          instrumentId: 'contract-catalog-instrument',
          side: 'sell',
          units: 2.5,
          unitPrice: 0.000000000001,
          fee: 0.75,
          time: '10:15',
          status: 'paused',
        },
        bootstrap: {
          id: 'contract-rule',
          name: 'Regla contrato editada',
          type: 'investment',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-investment',
          categoryId: 'contract-seed-investment-category',
          amount: 300.75,
          currency: 'USD',
          frequency: 'weekly',
          interval: 3,
          startDate: '2026-02-01',
          endDate: '2027-01-31',
          lastExecutionDate: '2026-03-01',
          nextRunDate: '2026-04-01',
          instrumentId: 'contract-catalog-instrument',
          side: 'sell',
          units: 2.5,
          unitPrice: 0.000000000001,
          fee: 0.75,
          time: '10:15',
          status: 'paused',
        },
        state: {
          id: 'contract-rule',
          description: 'Regla contrato editada',
          type: 'investment',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-investment',
          categoryId: 'contract-seed-investment-category',
          amount: 300.75,
          frequency: 'weekly',
          interval: 3,
          startDate: '2026-02-01',
          endDate: '2027-01-31',
          lastExecutionDate: '2026-03-01',
          nextOccurrenceDate: '2026-04-01',
          instrumentId: 'contract-catalog-instrument',
          side: 'sell',
          units: 2.5,
          unitPrice: 0.000000000001,
          fee: 0.75,
          time: '10:15',
          active: false,
        },
      },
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
    // Deleting a rule deletes its open unfulfilled occurrences and keeps the
    // fulfilled ones as history with their rule reference cleared (#656).
    removalChanges: (userId, ruleId) =>
      Effect.map(pendingMovementsRepository.listByRule(userId, ruleId), (occurrences) =>
        occurrences.map(({ id }) => ({ entityType: 'pendingMovement', entityId: id })),
      ),
    backup: {
      decode: (row, refs) =>
        Effect.gen(function* () {
          const accountId = refs.optionalId('account', row.accountId)
          const categoryId = refs.optionalId('category', row.categoryId)
          const destinationAccountId = refs.optionalId('account', row.destinationAccountId)
          if (accountId === undefined || categoryId === undefined) return null
          if (destinationAccountId === undefined) return null
          const type = stringOr(row.type, '')
          const instrumentId = isTrade(type) ? yield* decodeBackupInstrumentId(row, refs) : null
          // Old rows may lack either; the repository refuses them.
          if (isTrade(type) && (!instrumentId || !destinationAccountId)) return null
          return {
            id: undefined,
            name: stringOr(row.name, ''),
            type,
            accountId,
            destinationAccountId,
            categoryId,
            amount: numberOr(row.amount, 0),
            currency: stringOr(row.currency, 'EUR'),
            frequency: stringOr(row.frequency, 'monthly'),
            interval: typeof row.interval === 'number' ? row.interval : undefined,
            startDate: optionalString(row.startDate),
            endDate: optionalString(row.endDate),
            lastExecutionDate: optionalString(row.lastExecutionDate),
            nextRunDate: optionalString(row.nextRunDate),
            instrumentId,
            side: optionalString(row.side),
            units: optionalNumber(row.units),
            unitPrice: optionalNumber(row.unitPrice),
            fee: optionalNumber(row.fee),
            time: optionalString(row.time),
            status: typeof row.status === 'string' ? row.status : undefined,
          }
        }),
      restore: (userId, input) => recurringRulesRepository.create(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'recurringRule'>,
    EntityUpdatePayload<'recurringRule'>,
    typeof recurringRules,
    CreateRecurringRuleInput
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
      instrumentId: 'instrumentId',
      side: 'side',
      units: 'units',
      unitPrice: 'unitPrice',
      fee: 'feeMinor',
      time: 'time',
      transactionId: 'transactionId',
      ruleSnapshot: 'ruleSnapshot',
      status: 'status',
    },
    example: {
      command: {
        id: 'contract-pending',
        recurringRuleId: 'contract-seed-rule',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-investment',
        categoryId: 'contract-seed-investment-category',
        amount: 55.5,
        currency: 'EUR',
        dueDate: '2026-04-01',
        accountingMonth: 6,
        type: 'investment',
        description: 'Pendiente contrato',
        instrumentId: 'contract-catalog-instrument',
        side: 'sell',
        units: 2,
        unitPrice: 0.00001234,
        fee: 0.25,
        time: '11:00',
        transactionId: null,
        ruleSnapshot: '{"id":"contract-seed-rule","name":"Regla semilla"}',
        status: 'pending',
      },
      bootstrap: {
        id: 'contract-pending',
        recurringRuleId: 'contract-seed-rule',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-investment',
        categoryId: 'contract-seed-investment-category',
        amount: 55.5,
        currency: 'EUR',
        dueDate: '2026-04-01',
        accountingMonth: 6,
        type: 'investment',
        description: 'Pendiente contrato',
        instrumentId: 'contract-catalog-instrument',
        side: 'sell',
        units: 2,
        unitPrice: 0.00001234,
        fee: 0.25,
        time: '11:00',
        transactionId: null,
        ruleSnapshot: '{"id":"contract-seed-rule","name":"Regla semilla"}',
        status: 'pending',
      },
      state: {
        id: 'contract-pending',
        occurrenceKey: 'contract-seed-rule:2026-04-01',
        ruleId: 'contract-seed-rule',
        occurrenceDate: '2026-04-01',
        accountingMonth: 6,
        type: 'investment',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-investment',
        categoryId: 'contract-seed-investment-category',
        description: 'Pendiente contrato',
        amount: 55.5,
        instrumentId: 'contract-catalog-instrument',
        side: 'sell',
        units: 2,
        unitPrice: 0.00001234,
        fee: 0.25,
        time: '11:00',
        status: 'pending',
        transactionId: null,
        ruleSnapshot: '{"id":"contract-seed-rule","name":"Regla semilla"}',
      },
      update: {
        command: {
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-investment',
          categoryId: 'contract-seed-investment-category',
          amount: 66.25,
          currency: 'USD',
          dueDate: '2026-05-01',
          accountingMonth: 8,
          type: 'investment',
          description: 'Pendiente contrato editado',
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 4,
          unitPrice: 0.000000000001,
          fee: 0.5,
          time: '12:00',
          transactionId: null,
          status: 'pending',
        },
        bootstrap: {
          id: 'contract-pending',
          recurringRuleId: 'contract-seed-rule',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-investment',
          categoryId: 'contract-seed-investment-category',
          amount: 66.25,
          currency: 'USD',
          dueDate: '2026-05-01',
          accountingMonth: 8,
          type: 'investment',
          description: 'Pendiente contrato editado',
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 4,
          unitPrice: 0.000000000001,
          fee: 0.5,
          time: '12:00',
          transactionId: null,
          status: 'pending',
        },
        state: {
          id: 'contract-pending',
          occurrenceKey: 'contract-seed-rule:2026-05-01',
          ruleId: 'contract-seed-rule',
          occurrenceDate: '2026-05-01',
          accountingMonth: 8,
          type: 'investment',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-investment',
          categoryId: 'contract-seed-investment-category',
          description: 'Pendiente contrato editado',
          amount: 66.25,
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 4,
          unitPrice: 0.000000000001,
          fee: 0.5,
          time: '12:00',
          status: 'pending',
          transactionId: null,
        },
      },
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
    // #656/#657: the natural key (rule, due date) identifies the occurrence;
    // a duplicate create with another id resolves to the canonical row.
    findCreateDuplicate: (userId, data) => {
      const candidate = data as { recurringRuleId?: unknown; dueDate?: unknown }
      if (typeof candidate.recurringRuleId !== 'string' || !candidate.recurringRuleId) {
        return Effect.succeed(undefined)
      }
      if (typeof candidate.dueDate !== 'string' || !candidate.dueDate) {
        return Effect.succeed(undefined)
      }
      return Effect.map(
        pendingMovementsRepository.findByNaturalKey(
          userId,
          candidate.recurringRuleId,
          candidate.dueDate,
        ),
        asMaybeRow,
      )
    },
    backup: {
      decode: (row, refs) =>
        Effect.gen(function* () {
          const accountId = refs.optionalId('account', row.accountId)
          const categoryId = refs.optionalId('category', row.categoryId)
          const destinationAccountId = refs.optionalId('account', row.destinationAccountId)
          if (accountId === undefined || categoryId === undefined) return null
          if (destinationAccountId === undefined) return null
          const dueDate = stringOr(row.dueDate, '')
          const accountingMonth = asMonth(row.accountingMonth)
          const type = optionalString(row.type)
          const instrumentId = isTrade(type) ? yield* decodeBackupInstrumentId(row, refs) : null
          // Old rows may lack either; the repository refuses them.
          if (isTrade(type) && (!instrumentId || !destinationAccountId)) return null
          const status = typeof row.status === 'string' ? row.status : undefined
          const hasRuleRef =
            typeof row.recurringRuleId === 'string' && row.recurringRuleId.length > 0
          const mappedRuleId = hasRuleRef ? refs.id('recurringRule', row.recurringRuleId) : null
          // Unfulfilled occurrences need their rule; a fulfilled occurrence
          // keeps its history even if the rule was already deleted (#656).
          if (!mappedRuleId && status !== 'confirmed') return null
          const rawTransactionId = optionalString(row.transactionId)
          // The imported movement may get a new id; remap the occurrence link to
          // it (#656). A dangling reference is cleared instead of persisted.
          const transactionId = rawTransactionId
            ? (refs.id('transaction', rawTransactionId) ?? null)
            : null
          return {
            id: undefined,
            recurringRuleId: mappedRuleId ?? null,
            accountId,
            destinationAccountId,
            categoryId,
            amount: numberOr(row.amount, 0),
            currency: stringOr(row.currency, 'EUR'),
            dueDate,
            accountingMonth:
              accountingMonth && accountingMonth !== monthFromISO(dueDate) ? accountingMonth : null,
            type,
            description: optionalString(row.description),
            instrumentId,
            side: optionalString(row.side),
            units: optionalNumber(row.units),
            unitPrice: optionalNumber(row.unitPrice),
            fee: optionalNumber(row.fee),
            time: optionalString(row.time),
            transactionId,
            ruleSnapshot: optionalString(row.ruleSnapshot),
            status,
          }
        }),
      restore: (userId, input) => pendingMovementsRepository.create(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'pendingMovement'>,
    EntityUpdatePayload<'pendingMovement'>,
    typeof pendingMovements,
    CreatePendingMovementInput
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
    example: {
      command: {
        id: 'contract-budget-entry',
        categoryId: 'contract-seed-expense-category',
        year: 2026,
        month: 3,
        amount: 321.09,
        currency: 'EUR',
      },
      bootstrap: {
        id: 'contract-budget-entry',
        categoryId: 'contract-seed-expense-category',
        year: 2026,
        month: 3,
        amount: 321.09,
        currency: 'EUR',
      },
      state: {
        categoryId: 'contract-seed-expense-category',
        year: 2026,
        month: 3,
        amount: 321.09,
      },
      // The update payload of a budget entry is deliberately narrower than
      // its create (`amount`/`currency` only): identity does not travel.
      update: {
        command: {
          amount: 999.99,
          currency: 'USD',
        },
        bootstrap: {
          id: 'contract-budget-entry',
          categoryId: 'contract-seed-expense-category',
          year: 2026,
          month: 3,
          amount: 999.99,
          currency: 'USD',
        },
        state: {
          id: 'contract-budget-entry',
          categoryId: 'contract-seed-expense-category',
          year: 2026,
          month: 3,
          amount: 999.99,
        },
      },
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
    findSameEntity: (userId, data) =>
      Effect.map(
        budgetEntriesRepository.findByCell(userId, data as CreateBudgetEntryInput),
        asMaybeRow,
      ),
    yearFilter: (row, year) => row.year === year,
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const categoryId = refs.id('category', row.categoryId)
          if (!categoryId) return null
          return {
            id: undefined,
            categoryId,
            year: numberOr(row.year, new Date().getFullYear()),
            month: numberOr(row.month, 1),
            amount: numberOr(row.amount, 0),
            currency: stringOr(row.currency, 'EUR'),
          }
        }),
      restore: (userId, input) => budgetEntriesRepository.create(userId, input),
      restoreMany: (userId, inputs) => budgetEntriesRepository.createMany(userId, inputs),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'budgetEntry'>,
    EntityUpdatePayload<'budgetEntry'>,
    typeof budgetEntries,
    CreateBudgetEntryInput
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
    example: {
      command: {
        id: 'contract-goal',
        key: 'saving:contract-goal',
        categoryId: 'contract-seed-saving-category',
        name: 'Objetivo contrato',
        targetYear: 2030,
        targetMonth: 6,
        monthlyAmount: 150.75,
        targetAmount: 5000,
        currency: 'EUR',
      },
      bootstrap: {
        id: 'contract-goal',
        key: 'saving:contract-goal',
        categoryId: 'contract-seed-saving-category',
        name: 'Objetivo contrato',
        targetYear: 2030,
        targetMonth: 6,
        monthlyAmount: 150.75,
        targetAmount: 5000,
        currency: 'EUR',
      },
      state: {
        id: 'contract-goal',
        key: 'saving:contract-goal',
        categoryId: 'contract-seed-saving-category',
        name: 'Objetivo contrato',
        targetYear: 2030,
        targetMonth: 6,
        monthlyAmount: 150.75,
        targetAmount: 5000,
      },
      update: {
        command: {
          key: 'saving:contract-goal',
          categoryId: 'contract-seed-saving-category',
          name: 'Objetivo contrato editado',
          targetYear: 2031,
          targetMonth: 9,
          monthlyAmount: 200.5,
          targetAmount: 7500,
          currency: 'USD',
        },
        bootstrap: {
          id: 'contract-goal',
          key: 'saving:contract-goal',
          categoryId: 'contract-seed-saving-category',
          name: 'Objetivo contrato editado',
          targetYear: 2031,
          targetMonth: 9,
          monthlyAmount: 200.5,
          targetAmount: 7500,
          currency: 'USD',
        },
        state: {
          id: 'contract-goal',
          key: 'saving:contract-goal',
          categoryId: 'contract-seed-saving-category',
          name: 'Objetivo contrato editado',
          targetYear: 2031,
          targetMonth: 9,
          monthlyAmount: 200.5,
          targetAmount: 7500,
        },
      },
    },
    repository: {
      get: (userId, id) => Effect.map(goalsRepository.get(userId, id), asMaybeRow),
      list: (userId) => goalsRepository.listByUser(userId),
      create: (userId, data) => Effect.map(goalsRepository.create(userId, data), asRow),
      update: (userId, id, patch, expectedVersion) =>
        Effect.map(goalsRepository.update(userId, id, patch, expectedVersion), asMaybeRow),
      remove: (userId, id, expectedVersion) => goalsRepository.remove(userId, id, expectedVersion),
    },
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const categoryId = refs.optionalId('category', row.categoryId)
          if (categoryId === undefined) return null
          return {
            id: undefined,
            key: stringOr(row.key, ''),
            categoryId,
            name: stringOr(row.name, ''),
            targetYear: optionalNumber(row.targetYear),
            targetMonth: optionalNumber(row.targetMonth),
            monthlyAmount: optionalNumber(row.monthlyAmount),
            targetAmount: numberOr(row.targetAmount, 0),
            currency: stringOr(row.currency, 'EUR'),
            createdAt: pastInstant(row.createdAt),
          }
        }),
      restore: (userId, input) =>
        Effect.gen(function* () {
          // Older backups leave it out: the goal was there by its first contribution.
          const first =
            input.createdAt || !input.categoryId
              ? null
              : yield* transactionsRepository.firstDateOfCategory(userId, input.categoryId)
          return yield* goalsRepository.create(userId, {
            ...input,
            createdAt: input.createdAt ?? pastInstant(first && `${first}T12:00:00.000Z`),
          })
        }),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'goal'>,
    EntityUpdatePayload<'goal'>,
    typeof goals,
    CreateGoalInput
  >,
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
    // The stored `flow` is asserted at the bootstrap; in the `State` the
    // flow is derived from the allocations (#612), asserted there instead.
    example: {
      command: {
        id: 'contract-contribution',
        date: '2026-01-31',
        amount: 1000.5,
        currency: 'EUR',
        portfolioDate: '2026-01-30',
        portfolioValue: 1500.25,
        flow: 100.5,
        allocations: [
          { accountId: 'contract-seed-cash', amount: 600.25 },
          { accountId: 'contract-seed-investment', amount: 400.25 },
        ],
      },
      bootstrap: {
        id: 'contract-contribution',
        date: '2026-01-31',
        amount: 1000.5,
        currency: 'EUR',
        portfolioDate: '2026-01-30',
        portfolioValue: 1500.25,
        flow: 100.5,
        allocations: [
          { accountId: 'contract-seed-cash', amount: 600.25 },
          { accountId: 'contract-seed-investment', amount: 400.25 },
        ],
      },
      state: {
        id: 'contract-contribution',
        date: '2026-01-31',
        amount: 1000.5,
        portfolioDate: '2026-01-30',
        portfolioValue: 1500.25,
        flow: 1000.5,
        flowSource: 'allocations',
        flowAllocations: [
          { accountId: 'contract-seed-cash', amount: 600.25 },
          { accountId: 'contract-seed-investment', amount: 400.25 },
        ],
      },
      update: {
        command: {
          date: '2026-02-28',
          amount: 2000.75,
          currency: 'USD',
          portfolioDate: '2026-02-27',
          portfolioValue: 2500.5,
          flow: 200.25,
          allocations: [
            { accountId: 'contract-seed-cash', amount: 1200.5 },
            { accountId: 'contract-seed-investment', amount: 800.25 },
          ],
        },
        bootstrap: {
          id: 'contract-contribution',
          date: '2026-02-28',
          amount: 2000.75,
          currency: 'USD',
          portfolioDate: '2026-02-27',
          portfolioValue: 2500.5,
          flow: 200.25,
          allocations: [
            { accountId: 'contract-seed-cash', amount: 1200.5 },
            { accountId: 'contract-seed-investment', amount: 800.25 },
          ],
        },
        state: {
          id: 'contract-contribution',
          date: '2026-02-28',
          amount: 2000.75,
          portfolioDate: '2026-02-27',
          portfolioValue: 2500.5,
          flow: 2000.75,
          flowSource: 'allocations',
          flowAllocations: [
            { accountId: 'contract-seed-cash', amount: 1200.5 },
            { accountId: 'contract-seed-investment', amount: 800.25 },
          ],
        },
      },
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
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => ({
          id: undefined,
          date: stringOr(row.date, ''),
          amount: numberOr(row.amount, 0),
          currency: stringOr(row.currency, 'EUR'),
          portfolioDate: optionalString(row.portfolioDate),
          portfolioValue: optionalNumber(row.portfolioValue),
          flow: optionalNumber(row.flow),
          allocations: asRows(row.allocations).flatMap((allocation) => {
            const accountId = refs.optionalId('account', allocation.accountId)
            if (accountId === undefined || !hasUsableValues(allocation)) {
              refs.skipped('contributionAllocations')
              return []
            }
            return [
              {
                accountId,
                amount: numberOr(allocation.amount, 0),
                currency: stringOr(allocation.currency, 'EUR'),
              },
            ]
          }),
        })),
      restore: (userId, { allocations, ...input }, refs) =>
        Effect.gen(function* () {
          const created = yield* contributionsRepository.create(userId, input)
          for (const allocation of allocations) {
            yield* contributionsRepository.createAllocation(userId, {
              ...allocation,
              contributionId: created.id,
            })
            refs.imported('contributionAllocations')
          }
          return created
        }),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'contribution'>,
    EntityUpdatePayload<'contribution'>,
    typeof contributions,
    ContributionBackupInput,
    'allocations'
  >,
  userInstrument: {
    collection: 'userInstruments',
    table: userInstruments,
    updateDuplicateMessage: 'Ese símbolo ya lo usa otro instrumento.',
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
      reviewedSplit: 'reviewedSplit',
    },
    // #622: the ficha is only the link; the example's catalog fields land
    // on the shared catalog row (seeded with the example's fixed id), so the
    // bootstrap asserts the resolved catalog id.
    example: {
      command: {
        id: 'contract-user-instrument',
        instrumentId: 'contract-catalog-instrument',
        symbol: 'VWCE',
        market: 'XETRA',
        type: 'etf',
        currency: 'EUR',
        provider: 'yahoo',
        quoteSymbol: 'VWCE.DE',
        reviewedSplit: '2026-02-10',
      },
      bootstrap: {
        id: 'contract-user-instrument',
        instrumentId: 'contract-catalog-instrument',
        reviewedSplit: '2026-02-10',
      },
      state: {
        id: 'contract-catalog-instrument',
        type: 'etf',
        symbol: 'VWCE',
        quoteSymbol: 'VWCE.DE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
        reviewedSplit: '2026-02-10',
      },
      update: {
        command: {
          symbol: 'VWCE2',
          market: 'LONDON',
          type: 'fund',
          currency: 'USD',
          provider: 'coingecko',
          quoteSymbol: 'VWCE2.X',
          reviewedSplit: '2026-03-20',
        },
        bootstrap: {
          id: 'contract-user-instrument',
          instrumentId: 'contract-catalog-instrument',
          reviewedSplit: '2026-03-20',
        },
        state: {
          id: 'contract-catalog-instrument',
          type: 'fund',
          symbol: 'VWCE2',
          quoteSymbol: 'VWCE2.X',
          market: 'LONDON',
          currency: 'USD',
          provider: 'coingecko',
          active: true,
          reviewedSplit: '2026-03-20',
        },
      },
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
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          // #622: the ficha is only the link; the catalog travelled in
          // `instruments`, or travels in the row itself in an older backup.
          const instrumentId =
            typeof row.instrumentId === 'string'
              ? (refs.instruments.get(row.instrumentId) ?? row.instrumentId)
              : null
          if (!instrumentId && typeof row.symbol !== 'string') return null
          return {
            id: undefined,
            instrumentId,
            symbol: optionalString(row.symbol),
            market: optionalString(row.market),
            type: instrumentTypeOf(row),
            provider: optionalString(row.provider),
            quoteSymbol: optionalString(row.quoteSymbol),
            name: optionalString(row.name),
            currency: optionalString(row.currency) || 'EUR',
            reviewedSplit: isValidISODate(row.reviewedSplit) ? String(row.reviewedSplit) : null,
          }
        }),
      restore: (userId, input) => marketRepository.createUserInstrument(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'userInstrument'>,
    EntityUpdatePayload<'userInstrument'>,
    typeof userInstruments,
    CreateUserInstrumentInput,
    'symbol' | 'market' | 'type' | 'currency' | 'provider' | 'quoteSymbol'
  >,
  wealthSnapshot: {
    collection: 'wealthSnapshots',
    table: wealthSnapshots,
    updateDuplicateMessage: 'Ya hay un cierre de patrimonio de ese mes.',
    fields: {
      snapshotDate: 'snapshotDate',
      year: 'year',
      month: 'month',
      balances: 'balances',
    },
    // `snapshotDate` is asserted at the bootstrap; the decoded row does not
    // carry it to the `State`.
    example: {
      command: {
        id: 'contract-wealth-snapshot',
        snapshotDate: '2026-02-15',
        year: 2026,
        month: 2,
        balances: [
          { accountId: 'contract-seed-cash', balance: 1250.4, currency: 'EUR' },
          {
            accountId: 'contract-seed-investment',
            balance: 2500.75,
            currency: 'EUR',
            parts: {
              holdings: { 'contract-catalog-instrument': 1500.5 },
              other: 1000.25,
              before: { 'contract-catalog-instrument': { units: 12.5, cost: 1400.25 } },
            },
          },
        ],
      },
      bootstrap: {
        id: 'contract-wealth-snapshot',
        snapshotDate: '2026-02-15',
        year: 2026,
        month: 2,
        balances: [
          { accountId: 'contract-seed-cash', balance: 1250.4, currency: 'EUR' },
          {
            accountId: 'contract-seed-investment',
            balance: 2500.75,
            currency: 'EUR',
            parts: {
              holdings: { 'contract-catalog-instrument': 1500.5 },
              other: 1000.25,
              before: { 'contract-catalog-instrument': { units: 12.5, cost: 1400.25 } },
            },
          },
        ],
      },
      state: {
        id: 'contract-wealth-snapshot',
        year: 2026,
        month: 2,
        balances: {
          'contract-seed-cash': 1250.4,
          'contract-seed-investment': 2500.75,
        },
        parts: {
          'contract-seed-investment': {
            holdings: { 'contract-catalog-instrument': 1500.5 },
            other: 1000.25,
            before: { 'contract-catalog-instrument': { units: 12.5, cost: 1400.25 } },
          },
        },
      },
      update: {
        command: {
          snapshotDate: '2026-02-20',
          year: 2026,
          month: 2,
          balances: [
            { accountId: 'contract-seed-cash', balance: 3000.1, currency: 'USD' },
            {
              accountId: 'contract-seed-investment',
              balance: 4000.2,
              currency: 'USD',
              parts: { holdings: { 'contract-catalog-instrument': null } },
            },
          ],
        },
        bootstrap: {
          id: 'contract-wealth-snapshot',
          snapshotDate: '2026-02-20',
          year: 2026,
          month: 2,
          balances: [
            { accountId: 'contract-seed-cash', balance: 3000.1, currency: 'USD' },
            {
              accountId: 'contract-seed-investment',
              balance: 4000.2,
              currency: 'USD',
              parts: { holdings: { 'contract-catalog-instrument': null } },
            },
          ],
        },
        state: {
          id: 'contract-wealth-snapshot',
          year: 2026,
          month: 2,
          balances: {
            'contract-seed-cash': 3000.1,
            'contract-seed-investment': 4000.2,
          },
          parts: {
            'contract-seed-investment': { holdings: { 'contract-catalog-instrument': null } },
          },
        },
      },
    },
    repository: {
      get: (userId, id) =>
        Effect.gen(function* () {
          const row = yield* wealthRepository.get(userId, id)
          if (!row) return undefined
          return { ...row, balances: yield* wealthRepository.listBalancesBySnapshot(userId, id) }
        }),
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
          const { balances, balanceChanges, ...input } = patch
          const row = yield* wealthRepository.update(userId, id, input, expectedVersion)
          if (!row) return undefined
          const stored = yield* wealthRepository.listBalancesBySnapshot(userId, row.id)
          const next = balanceChanges
            ? applyBalanceChanges<Omit<CreateSnapshotBalanceInput, 'snapshotId'>>(
                balances ?? stored,
                balanceChanges,
              )
            : balances && keepParts(stored, balances)
          const balanceRows = next
            ? yield* wealthRepository.replaceBalances(
                userId,
                row.id,
                next.map((balance) => ({ ...balance })),
              )
            : stored
          return { ...row, balances: balanceRows }
        }),
      remove: (userId, id, expectedVersion) => wealthRepository.remove(userId, id, expectedVersion),
    },
    findSameEntity: (userId, data) =>
      Effect.map(
        wealthRepository.findByMonth(userId, data as CreateWealthSnapshotInput),
        asMaybeRow,
      ),
    // The other device's accounts keep their balances.
    editOfCreate: ({ balances, ...patch }) => ({ ...patch, balanceChanges: balances ?? [] }),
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
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => ({
          id: undefined,
          snapshotDate: stringOr(row.snapshotDate, ''),
          year: numberOr(row.year, new Date().getFullYear()),
          month: numberOr(row.month, 1),
          balances: asRows(row.balances).flatMap((balance) => {
            const accountId = refs.optionalId('account', balance.accountId)
            if (accountId === undefined || !hasUsableValues(balance)) {
              refs.skipped('snapshotBalances')
              return []
            }
            return [
              {
                accountId,
                balance: numberOr(balance.balance, 0),
                currency: stringOr(balance.currency, 'EUR'),
                parts: partsFromBackup(balance.parts, refs),
              },
            ]
          }),
        })),
      restore: (userId, { balances, ...input }, refs) =>
        Effect.gen(function* () {
          const created = yield* wealthRepository.create(userId, input)
          for (const balance of balances) {
            yield* wealthRepository.createBalance(userId, { ...balance, snapshotId: created.id })
            refs.imported('snapshotBalances')
          }
          return created
        }),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'wealthSnapshot'>,
    EntityUpdatePayload<'wealthSnapshot'>,
    typeof wealthSnapshots,
    WealthSnapshotBackupInput,
    'balances'
  >,
  stockeventsMapping: {
    collection: 'stockeventsSymbolMappings',
    table: stockeventsSymbolMappings,
    fields: {
      categoryId: 'categoryId',
      instrumentId: 'instrumentId',
      stockeventsSymbol: 'stockeventsSymbol',
      sync: 'sync',
      watchlistId: 'watchlistId',
      hidden: 'hidden',
    },
    // Flags travel as 0/1 in the server row; the projection uppercases the
    // symbol into `symbol`/`targetSymbol` in the `State`.
    example: {
      command: {
        id: 'contract-stockevents-mapping',
        categoryId: 'contract-seed-expense-category',
        instrumentId: 'contract-catalog-instrument',
        stockeventsSymbol: 'aged.mi',
        sync: true,
        watchlistId: 'watchlist-1',
        hidden: true,
      },
      bootstrap: {
        id: 'contract-stockevents-mapping',
        categoryId: 'contract-seed-expense-category',
        instrumentId: 'contract-catalog-instrument',
        stockeventsSymbol: 'aged.mi',
        sync: 1,
        watchlistId: 'watchlist-1',
        hidden: 1,
      },
      state: {
        id: 'contract-stockevents-mapping',
        instrumentId: 'contract-catalog-instrument',
        symbol: 'AGED.MI',
        targetSymbol: 'AGED.MI',
        sync: true,
        watchlistId: 'watchlist-1',
        hidden: true,
      },
      update: {
        command: {
          categoryId: 'contract-seed-expense-category',
          instrumentId: null,
          stockeventsSymbol: 'msci.mi',
          sync: false,
          watchlistId: 'watchlist-2',
          hidden: false,
        },
        bootstrap: {
          id: 'contract-stockevents-mapping',
          categoryId: 'contract-seed-expense-category',
          instrumentId: null,
          stockeventsSymbol: 'msci.mi',
          sync: 0,
          watchlistId: 'watchlist-2',
          hidden: 0,
        },
        state: {
          id: 'contract-stockevents-mapping',
          instrumentId: null,
          symbol: 'MSCI.MI',
          targetSymbol: 'MSCI.MI',
          sync: false,
          watchlistId: 'watchlist-2',
          hidden: false,
        },
      },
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
            instrumentId: data.instrumentId ?? null,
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
              instrumentId: patch.instrumentId,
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
    findSameEntity: (userId, data) => {
      const { instrumentId } = data as CreateStockeventsSymbolMappingInput
      return instrumentId
        ? Effect.map(
            stockeventsSymbolMappingsRepository.findByInstrument(userId, instrumentId),
            asMaybeRow,
          )
        : Effect.succeed(undefined)
    },
    backup: {
      decode: (row, refs) =>
        Effect.gen(function* () {
          const categoryId = refs.optionalId('category', row.categoryId)
          if (categoryId === undefined) return null
          // Without its instrument, as in an older backup, it is inferred from the ticker again.
          const instrumentId = yield* decodeBackupInstrumentId(row, refs)
          return {
            id: undefined,
            categoryId,
            instrumentId,
            stockeventsSymbol: stringOr(row.stockeventsSymbol, ''),
            sync: isFlagSet(row.sync),
            watchlistId: optionalString(row.watchlistId),
            hidden: isFlagSet(row.hidden),
          }
        }),
      restore: (userId, input) => stockeventsSymbolMappingsRepository.create(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'stockeventsMapping'>,
    EntityUpdatePayload<'stockeventsMapping'>,
    typeof stockeventsSymbolMappings,
    CreateStockeventsSymbolMappingInput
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
    example: {
      command: {
        id: 'contract-cash-entry',
        contributionDate: '2026-01-15',
        accountId: 'contract-seed-cash',
        watchlistId: 'watchlist-1',
        syncedAmount: 42.5,
        currency: 'EUR',
      },
      bootstrap: {
        id: 'contract-cash-entry',
        contributionDate: '2026-01-15',
        accountId: 'contract-seed-cash',
        watchlistId: 'watchlist-1',
        syncedAmount: 42.5,
        currency: 'EUR',
      },
      state: {
        contributionDate: '2026-01-15',
        accountId: 'contract-seed-cash',
        watchlistId: 'watchlist-1',
        syncedAmount: 42.5,
      },
      // The update upserts by its natural key (date, account, watchlist), so
      // the patch repeats the key and changes only what it may change.
      update: {
        command: {
          contributionDate: '2026-01-15',
          accountId: 'contract-seed-cash',
          watchlistId: 'watchlist-1',
          syncedAmount: 84.25,
          currency: 'USD',
        },
        bootstrap: {
          id: 'contract-cash-entry',
          contributionDate: '2026-01-15',
          accountId: 'contract-seed-cash',
          watchlistId: 'watchlist-1',
          syncedAmount: 84.25,
          currency: 'USD',
        },
        state: {
          contributionDate: '2026-01-15',
          accountId: 'contract-seed-cash',
          watchlistId: 'watchlist-1',
          syncedAmount: 84.25,
        },
      },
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
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const accountId = refs.optionalId('account', row.accountId)
          if (accountId === undefined) return null
          if (typeof row.watchlistId !== 'string' || !row.watchlistId) return null
          return {
            id: undefined,
            contributionDate: stringOr(row.contributionDate, ''),
            accountId,
            watchlistId: row.watchlistId,
            syncedAmount: numberOr(row.syncedAmount, 0),
            currency: stringOr(row.currency, 'EUR'),
          }
        }),
      restore: (userId, input) => stockeventsCashMappingsRepository.upsertSyncEntry(userId, input),
    },
  } satisfies EntityEntry<
    EntityCreatePayload<'stockeventsCashEntry'>,
    EntityUpdatePayload<'stockeventsCashEntry'>,
    typeof stockeventsCashSyncEntries,
    UpsertCashSyncEntryInput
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

export function removalChangesFor(
  userId: string,
  entityType: SyncEntityType,
  entityId: string,
): RowEffect<readonly RemovalChange[]> {
  const entry = entryFor(entityType)
  return entry.removalChanges ? entry.removalChanges(userId, entityId) : Effect.succeed([])
}

export function findCreateDuplicate(
  userId: string,
  entityType: SyncEntityType,
  data: unknown,
): RowEffect<VersionedEntityRow | undefined> {
  const entry = entryFor(entityType)
  return entry.findCreateDuplicate
    ? entry.findCreateDuplicate(userId, data)
    : Effect.succeed(undefined)
}

export function findSameEntity(
  userId: string,
  entityType: SyncEntityType,
  data: unknown,
): RowEffect<VersionedEntityRow | undefined> {
  return entryFor(entityType).findSameEntity?.(userId, data) ?? Effect.succeed(undefined)
}

/** The patch that applies a create to the row `findSameEntity` found. */
export function editOfCreate(
  entityType: SyncEntityType,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  return entryFor(entityType).editOfCreate?.(patch) ?? patch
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

export function updateDuplicateMessage(entityType: SyncEntityType): string {
  return entryFor(entityType).updateDuplicateMessage ?? 'Ya existe otra entidad con esos datos.'
}

export function removeEntity(
  userId: string,
  entityType: SyncEntityType,
  entityId: string,
  expectedVersion: number,
): RowEffect<boolean> {
  return entryFor(entityType).repository.remove(userId, entityId, expectedVersion)
}

// -- read-only server-owned entities (#659) -----------------------------------

const INTEGRATION_SYNC_STATUS_LIST: readonly string[] = [
  'success',
  'warning',
  'failed',
  'attention',
]
const PROVIDER_COMPATIBILITY_LIST: readonly string[] = [
  'compatible',
  'incompatible',
  'pending_review',
]
const MOVEMENT_LINK_ROLE_LIST: readonly string[] = ['origin', 'mirror']

function optionalSyncStatus(value: unknown): IntegrationSyncStatus | null {
  return typeof value === 'string' && INTEGRATION_SYNC_STATUS_LIST.includes(value)
    ? (value as IntegrationSyncStatus)
    : null
}

function optionalCompatibility(value: unknown): ProviderOperationCompatibility | null {
  return typeof value === 'string' && PROVIDER_COMPATIBILITY_LIST.includes(value)
    ? (value as ProviderOperationCompatibility)
    : null
}

function optionalRole(value: unknown): MovementLinkRole | null {
  return typeof value === 'string' && MOVEMENT_LINK_ROLE_LIST.includes(value)
    ? (value as MovementLinkRole)
    : null
}

function optionalSide(value: unknown): ProviderOperationSide | null {
  return value === 'buy' || value === 'sell' ? value : null
}

/** Canonical, as it is stored; what is not a decimal stays as it came and the import skips its row. */
function optionalDecimal(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  try {
    return toCanonicalDecimal(value)
  } catch {
    return typeof value === 'string' ? value : null
  }
}

function optionalCounts(value: unknown): Record<string, number> | null {
  if (!isObject(value)) return null
  const entries = Object.entries(value).flatMap(([key, count]) =>
    typeof count === 'number' && Number.isFinite(count) ? [[key, count] as const] : [],
  )
  return entries.length ? Object.fromEntries(entries) : null
}

export interface ReadOnlyEntityEntryBase {
  collection: string
  table: VersionedTable
  repository: {
    list(userId: string): RowEffect<readonly unknown[]>
  }
  backup: {
    decode(row: BackupRow, refs: BackupRefs): RowEffect<unknown>
    restore(userId: string, input: never, refs: BackupRefs): RowEffect<{ id: string }>
  }
}

interface ReadOnlyEntityEntry<Backup> extends Omit<ReadOnlyEntityEntryBase, 'backup'> {
  backup: {
    decode(row: BackupRow, refs: BackupRefs): RowEffect<Backup | null>
    restore(userId: string, input: Backup, refs: BackupRefs): RowEffect<{ id: string }>
  }
}

export const READ_ONLY_ENTITY_REGISTRY: {
  [T in ReadOnlyEntityType]: ReadOnlyEntityEntryBase
} = {
  integrationConnection: {
    collection: 'integrationConnections',
    table: integrationConnections,
    repository: {
      list: (userId) => integrationsRepository.listConnectionsByUser(userId),
    },
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const accountId = refs.optionalId('account', row.accountId)
          if (accountId === undefined) return null
          return {
            id: undefined,
            provider: stringOr(row.provider, ''),
            accountId,
            settings:
              row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings)
                ? (row.settings as Record<string, unknown>)
                : null,
            cursor: optionalString(row.cursor),
            lastAttemptAt: optionalString(row.lastAttemptAt),
            lastAttemptStatus: optionalSyncStatus(row.lastAttemptStatus),
            lastError: optionalString(row.lastError),
            lastSuccessAt: optionalString(row.lastSuccessAt),
            lastCounts: optionalCounts(row.lastCounts),
            needsAttention: isFlagSet(row.needsAttention),
          }
        }),
      restore: (userId, input) => integrationsRepository.createConnection(userId, input as never),
    },
  } satisfies ReadOnlyEntityEntry<CreateIntegrationConnectionInput>,
  providerOperation: {
    collection: 'providerOperations',
    table: providerOperations,
    repository: {
      list: (userId) => integrationsRepository.listProviderOperationsByUser(userId),
    },
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const connectionId = refs.id('integrationConnection', row.connectionId)
          if (!connectionId) return null
          let instrumentId: string | null = null
          if (typeof row.instrumentId === 'string' && row.instrumentId) {
            instrumentId = refs.instruments.get(row.instrumentId) ?? null
            if (!instrumentId && !optionalString(row.symbol)) return null
          }
          const compatibility =
            row.compatibility === undefined
              ? 'compatible'
              : optionalCompatibility(row.compatibility)
          if (!compatibility) return null
          return {
            id: undefined,
            connectionId,
            provider: stringOr(row.provider, ''),
            externalId: stringOr(row.externalId, ''),
            executedAt: optionalString(row.executedAt),
            timeZone: optionalString(row.timeZone),
            side: optionalSide(row.side),
            instrumentId,
            symbol: optionalString(row.symbol),
            quantity: optionalDecimal(row.quantity),
            unitPrice: optionalDecimal(row.unitPrice),
            fee: optionalDecimal(row.fee),
            amount: optionalDecimal(row.amount),
            currency: optionalString(row.currency),
            compatibility,
            compatibilityReason: optionalString(row.compatibilityReason),
          }
        }),
      restore: (userId, input) =>
        integrationsRepository.createProviderOperation(userId, input as never),
    },
  } satisfies ReadOnlyEntityEntry<CreateProviderOperationInput>,
  movementLink: {
    collection: 'movementLinks',
    table: movementLinks,
    repository: {
      list: (userId) => integrationsRepository.listMovementLinksByUser(userId),
    },
    backup: {
      decode: (row, refs) =>
        Effect.sync(() => {
          const connectionId = refs.id('integrationConnection', row.connectionId)
          const providerOperationId = refs.id('providerOperation', row.providerOperationId)
          const transactionId = refs.id('transaction', row.transactionId)
          if (!connectionId || !providerOperationId || !transactionId) return null
          const role = row.role === undefined ? 'origin' : optionalRole(row.role)
          if (!role) return null
          return {
            id: undefined,
            provider: stringOr(row.provider, ''),
            connectionId,
            providerOperationId,
            transactionId,
            role,
            reason: optionalString(row.reason),
            confidence: optionalString(row.confidence),
            linkedAt: stringOr(row.linkedAt, ''),
          }
        }),
      restore: (userId, input) => integrationsRepository.createMovementLink(userId, input as never),
    },
  } satisfies ReadOnlyEntityEntry<CreateMovementLinkInput>,
} satisfies Record<ReadOnlyEntityType, ReadOnlyEntityEntryBase>
