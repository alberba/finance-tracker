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
import { nestOperation, type FlatOperation } from '../../operation'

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

interface EntityEntryBase {
  collection: string
  table: SQLiteTable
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
    example: {
      command: {
        id: 'contract-account',
        name: 'Cuenta contrato',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 1234.56,
        isArchived: true,
      },
      bootstrap: {
        id: 'contract-account',
        name: 'Cuenta contrato',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 1234.56,
        isArchived: true,
      },
      state: {
        id: 'contract-account',
        name: 'Cuenta contrato',
        kind: 'cash',
        openingBalance: 1234.56,
        archived: true,
      },
      update: {
        command: {
          name: 'Cuenta contrato editada',
          kind: 'investment',
          currency: 'USD',
          openingBalance: 4321.09,
          isArchived: false,
        },
        bootstrap: {
          id: 'contract-account',
          name: 'Cuenta contrato editada',
          kind: 'investment',
          currency: 'USD',
          openingBalance: 4321.09,
          isArchived: false,
        },
        state: {
          id: 'contract-account',
          name: 'Cuenta contrato editada',
          kind: 'investment',
          openingBalance: 4321.09,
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
  } satisfies EntityEntry<
    EntityCreatePayload<'account'>,
    EntityUpdatePayload<'account'>,
    typeof accounts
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
        operation: {
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 10,
          unitPrice: 120.5,
          fee: 1.2,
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
        tradeDetail: {
          instrumentId: 'contract-catalog-instrument',
          side: 'buy',
          units: 10,
          unitPrice: 120.5,
          fee: 1.2,
          currency: 'USD',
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
        symbol: 'VWCE',
        instrumentId: 'contract-catalog-instrument',
        side: 'buy',
        units: 10,
        unitPrice: 120.5,
        fee: 1.2,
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
            unitPrice: 99.5,
            fee: 0.5,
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
          tradeDetail: {
            instrumentId: 'contract-catalog-instrument',
            side: 'sell',
            units: 3,
            unitPrice: 99.5,
            fee: 0.5,
            currency: 'USD',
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
          symbol: 'VWCE',
          instrumentId: 'contract-catalog-instrument',
          side: 'sell',
          units: 3,
          unitPrice: 99.5,
          fee: 0.5,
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
    // A saving rule: the only type whose destination survives to the State.
    // The operation fields travel flat regardless — the example sets every
    // field so dropping any of them fails this entity's contract.
    example: {
      command: {
        id: 'contract-rule',
        name: 'Regla contrato',
        type: 'saving',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-cash-2',
        categoryId: 'contract-seed-saving-category',
        amount: 200.25,
        currency: 'EUR',
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        lastExecutionDate: '2026-02-01',
        nextRunDate: '2026-03-01',
        symbol: 'VWCE',
        side: 'buy',
        units: 1.5,
        unitPrice: 133.33,
        fee: 0.5,
        time: '09:00',
        status: 'active',
      },
      bootstrap: {
        id: 'contract-rule',
        name: 'Regla contrato',
        type: 'saving',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-cash-2',
        categoryId: 'contract-seed-saving-category',
        amount: 200.25,
        currency: 'EUR',
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        lastExecutionDate: '2026-02-01',
        nextRunDate: '2026-03-01',
        symbol: 'VWCE',
        side: 'buy',
        units: 1.5,
        unitPrice: 133.33,
        fee: 0.5,
        time: '09:00',
        status: 'active',
      },
      state: {
        id: 'contract-rule',
        description: 'Regla contrato',
        type: 'saving',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-cash-2',
        categoryId: 'contract-seed-saving-category',
        amount: 200.25,
        frequency: 'monthly',
        interval: 2,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        lastExecutionDate: '2026-02-01',
        nextOccurrenceDate: '2026-03-01',
        symbol: 'VWCE',
        side: 'buy',
        units: 1.5,
        unitPrice: 133.33,
        fee: 0.5,
        time: '09:00',
        active: true,
      },
      update: {
        command: {
          name: 'Regla contrato editada',
          type: 'saving',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-cash',
          categoryId: 'contract-seed-saving-category',
          amount: 300.75,
          currency: 'USD',
          frequency: 'weekly',
          interval: 3,
          startDate: '2026-02-01',
          endDate: '2027-01-31',
          lastExecutionDate: '2026-03-01',
          nextRunDate: '2026-04-01',
          symbol: 'FNDX',
          side: 'sell',
          units: 2.5,
          unitPrice: 110.25,
          fee: 0.75,
          time: '10:15',
          status: 'paused',
        },
        bootstrap: {
          id: 'contract-rule',
          name: 'Regla contrato editada',
          type: 'saving',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-cash',
          categoryId: 'contract-seed-saving-category',
          amount: 300.75,
          currency: 'USD',
          frequency: 'weekly',
          interval: 3,
          startDate: '2026-02-01',
          endDate: '2027-01-31',
          lastExecutionDate: '2026-03-01',
          nextRunDate: '2026-04-01',
          symbol: 'FNDX',
          side: 'sell',
          units: 2.5,
          unitPrice: 110.25,
          fee: 0.75,
          time: '10:15',
          status: 'paused',
        },
        state: {
          id: 'contract-rule',
          description: 'Regla contrato editada',
          type: 'saving',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-cash',
          categoryId: 'contract-seed-saving-category',
          amount: 300.75,
          frequency: 'weekly',
          interval: 3,
          startDate: '2026-02-01',
          endDate: '2027-01-31',
          lastExecutionDate: '2026-03-01',
          nextOccurrenceDate: '2026-04-01',
          symbol: 'FNDX',
          side: 'sell',
          units: 2.5,
          unitPrice: 110.25,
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
    example: {
      command: {
        id: 'contract-pending',
        recurringRuleId: 'contract-seed-rule',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-cash-2',
        categoryId: 'contract-seed-saving-category',
        amount: 55.5,
        currency: 'EUR',
        dueDate: '2026-04-01',
        accountingMonth: 6,
        type: 'saving',
        description: 'Pendiente contrato',
        symbol: 'VWCE',
        side: 'sell',
        units: 2,
        unitPrice: 99.5,
        fee: 0.25,
        time: '11:00',
        transactionId: null,
        status: 'pending',
      },
      bootstrap: {
        id: 'contract-pending',
        recurringRuleId: 'contract-seed-rule',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-cash-2',
        categoryId: 'contract-seed-saving-category',
        amount: 55.5,
        currency: 'EUR',
        dueDate: '2026-04-01',
        accountingMonth: 6,
        type: 'saving',
        description: 'Pendiente contrato',
        symbol: 'VWCE',
        side: 'sell',
        units: 2,
        unitPrice: 99.5,
        fee: 0.25,
        time: '11:00',
        transactionId: null,
        status: 'pending',
      },
      state: {
        id: 'contract-pending',
        occurrenceKey: 'contract-seed-rule:2026-04-01',
        ruleId: 'contract-seed-rule',
        occurrenceDate: '2026-04-01',
        accountingMonth: 6,
        type: 'saving',
        accountId: 'contract-seed-cash',
        destinationAccountId: 'contract-seed-cash-2',
        categoryId: 'contract-seed-saving-category',
        description: 'Pendiente contrato',
        amount: 55.5,
        symbol: 'VWCE',
        side: 'sell',
        units: 2,
        unitPrice: 99.5,
        fee: 0.25,
        time: '11:00',
        status: 'pending',
        transactionId: null,
      },
      update: {
        command: {
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-cash',
          categoryId: 'contract-seed-saving-category',
          amount: 66.25,
          currency: 'USD',
          dueDate: '2026-05-01',
          accountingMonth: 8,
          type: 'saving',
          description: 'Pendiente contrato editado',
          symbol: 'FNDX',
          side: 'buy',
          units: 4,
          unitPrice: 88.5,
          fee: 0.5,
          time: '12:00',
          transactionId: null,
          status: 'pending',
        },
        bootstrap: {
          id: 'contract-pending',
          recurringRuleId: 'contract-seed-rule',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-cash',
          categoryId: 'contract-seed-saving-category',
          amount: 66.25,
          currency: 'USD',
          dueDate: '2026-05-01',
          accountingMonth: 8,
          type: 'saving',
          description: 'Pendiente contrato editado',
          symbol: 'FNDX',
          side: 'buy',
          units: 4,
          unitPrice: 88.5,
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
          type: 'saving',
          accountId: 'contract-seed-cash-2',
          destinationAccountId: 'contract-seed-cash',
          categoryId: 'contract-seed-saving-category',
          description: 'Pendiente contrato editado',
          amount: 66.25,
          symbol: 'FNDX',
          side: 'buy',
          units: 4,
          unitPrice: 88.5,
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
      },
      bootstrap: {
        id: 'contract-user-instrument',
        instrumentId: 'contract-catalog-instrument',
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
      },
      update: {
        command: {
          symbol: 'VWCE2',
          market: 'LONDON',
          type: 'fund',
          currency: 'USD',
          provider: 'coingecko',
          quoteSymbol: 'VWCE2.X',
        },
        bootstrap: {
          id: 'contract-user-instrument',
          instrumentId: 'contract-catalog-instrument',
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
          { accountId: 'contract-seed-investment', balance: 2500.75, currency: 'EUR' },
        ],
      },
      bootstrap: {
        id: 'contract-wealth-snapshot',
        snapshotDate: '2026-02-15',
        year: 2026,
        month: 2,
        balances: [
          { accountId: 'contract-seed-cash', balance: 1250.4, currency: 'EUR' },
          { accountId: 'contract-seed-investment', balance: 2500.75, currency: 'EUR' },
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
      },
      update: {
        command: {
          snapshotDate: '2026-02-20',
          year: 2026,
          month: 2,
          balances: [
            { accountId: 'contract-seed-cash', balance: 3000.1, currency: 'USD' },
            { accountId: 'contract-seed-investment', balance: 4000.2, currency: 'USD' },
          ],
        },
        bootstrap: {
          id: 'contract-wealth-snapshot',
          snapshotDate: '2026-02-20',
          year: 2026,
          month: 2,
          balances: [
            { accountId: 'contract-seed-cash', balance: 3000.1, currency: 'USD' },
            { accountId: 'contract-seed-investment', balance: 4000.2, currency: 'USD' },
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
        },
      },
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
    // Flags travel as 0/1 in the server row; the projection uppercases the
    // symbol into `symbol`/`targetSymbol` in the `State`.
    example: {
      command: {
        id: 'contract-stockevents-mapping',
        categoryId: 'contract-seed-expense-category',
        stockeventsSymbol: 'aged.mi',
        sync: true,
        watchlistId: 'watchlist-1',
        hidden: true,
      },
      bootstrap: {
        id: 'contract-stockevents-mapping',
        categoryId: 'contract-seed-expense-category',
        stockeventsSymbol: 'aged.mi',
        sync: 1,
        watchlistId: 'watchlist-1',
        hidden: 1,
      },
      state: {
        symbol: 'AGED.MI',
        targetSymbol: 'AGED.MI',
        sync: true,
        watchlistId: 'watchlist-1',
        hidden: true,
      },
      update: {
        command: {
          categoryId: 'contract-seed-expense-category',
          stockeventsSymbol: 'msci.mi',
          sync: false,
          watchlistId: 'watchlist-2',
          hidden: false,
        },
        bootstrap: {
          id: 'contract-stockevents-mapping',
          categoryId: 'contract-seed-expense-category',
          stockeventsSymbol: 'msci.mi',
          sync: 0,
          watchlistId: 'watchlist-2',
          hidden: 0,
        },
        state: {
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
