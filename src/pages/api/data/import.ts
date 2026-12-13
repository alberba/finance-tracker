/**
 * `POST /api/data/import` (WP4) — accepts the same shape `GET
 * /api/data/export` produces (every collection optional) and re-creates it
 * for the authenticated user, inside one transaction.
 *
 * Every imported row gets a **new** server-generated id (repositories never
 * accept a client-supplied `id` — see WP1's "UUIDv7 generated server-side"
 * design decision), so foreign keys in the import payload (`accountId`,
 * `categoryId`, `recurringRuleId`, `contributionId`, `snapshotId`) are
 * remapped from the payload's old ids to the newly created rows' ids as
 * each collection is inserted, in dependency order (categories/accounts
 * first, leaf rows last). Rows whose referenced parent wasn't present in
 * the same payload (or itself failed to import) are skipped and reported
 * under `skipped`, rather than failing the whole import.
 *
 * The collections are walked through the entity registry (#619): the loop
 * below iterates `SYNC_ENTITY_TYPES` in registry order — which is also a
 * valid dependency order — and each entity's row builder lives in
 * `IMPORT_ENTITY_ROWS`, keyed by the same type so a new entity cannot be
 * forgotten. `twrLiquidityAccounts` and `stockeventsCashMappings` are not
 * sync entities; they are imported as extras after the registry loop,
 * before the settings singleton.
 *
 * With `?mode=replace` the user's current rows are wiped first, in the same
 * transaction, so restoring a backup leaves exactly the backup — not the
 * backup appended to what was there. Without it the rows are added.
 *
 * `integration_credentials` is never accepted here — the export never
 * includes it, and this route does not touch that repository.
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../../db/client'
import * as accountsRepository from '../../../db/repositories/accounts'
import * as transactionsRepository from '../../../db/repositories/transactions'
import * as subscriptionsRepository from '../../../db/repositories/subscriptions'
import * as recurringRulesRepository from '../../../db/repositories/recurring-rules'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import * as budgetEntriesRepository from '../../../db/repositories/budget-entries'
import * as goalsRepository from '../../../db/repositories/goals'
import { parseDashboardLayout } from '../../../lib/dashboard-layout'
import { asMonth } from '../../../lib/month'
import { monthFromISO } from '../../../scripts/utils'
import { parseInvestmentGrouping } from '../../../lib/investment-grouping'
import { runServer } from '../../../lib/server/runtime'
import type { Db } from '../../../db/repositories/shared'
import * as wealthRepository from '../../../db/repositories/wealth'
import * as contributionsRepository from '../../../db/repositories/contributions'
import * as marketRepository from '../../../db/repositories/market'
import * as stockeventsSymbolMappingsRepository from '../../../db/repositories/stockevents-symbol-mappings'
import * as stockeventsCashMappingsRepository from '../../../db/repositories/stockevents-cash-mappings'
import * as userSettingsRepository from '../../../db/repositories/user-settings'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import * as syncRepository from '../../../db/repositories/sync'
import { runInTransaction } from '../../../db/repositories/shared'
import type { MovementOperationInput } from '../../../db/repositories/transactions'
import type { RemoteOperation } from '../../../lib/bitvavo-types'
import { DATA_EXPORT_FORMAT } from '../../../lib/data-export-format'
import { wipeUserData } from '../../../lib/server/wipe-user-data'
import { quoteConfigurationSchema } from '../../../lib/server/sync/command-schemas'
import { SYNC_ENTITY_TYPES, type SyncEntityType } from '../../../lib/server/sync/command-schemas'
import { SYNC_ENTITY_REGISTRY } from '../../../lib/server/sync/entity-registry'

type Row = Record<string, unknown>

function remapId(map: Map<string, string>, oldId: unknown): string | undefined {
  if (typeof oldId !== 'string') {
    return undefined
  }
  return map.get(oldId)
}

/** Remaps an optional nullable FK field: `undefined` in → `undefined` out; present-but-unresolvable → `"__skip__"` sentinel. */
function remapOptionalId(
  map: Map<string, string>,
  oldId: unknown,
): string | null | undefined | '__skip__' {
  if (oldId === undefined) {
    return undefined
  }
  if (oldId === null) {
    return null
  }
  const mapped = remapId(map, oldId)
  return mapped ?? '__skip__'
}

interface ImportSummary {
  imported: Record<string, number>
  skipped: Record<string, number>
}

/** What a per-entity row builder needs from the import in progress. */
interface ImportContext {
  tx: Db
  userId: string
  categoryIdMap: Map<string, string>
  accountIdMap: Map<string, string>
  recurringRuleIdMap: Map<string, string>
  wealthSnapshotIdMap: Map<string, string>
  contributionIdMap: Map<string, string>
  imported(key: string): void
  skipped(key: string): void
}

type ImportEntityRows = (ctx: ImportContext, rows: Row[]) => Promise<void>

/**
 * How each registry collection is re-created from a backup row. The
 * coercions and defaults are the import's own (a backup row is untrusted
 * input, unlike a validated sync command), so they live here rather than in
 * the registry; the registry owns the collection order and names.
 */
const IMPORT_ENTITY_ROWS: Record<SyncEntityType, ImportEntityRows> = {
  account: async (ctx, rows) => {
    for (const row of rows) {
      const created = await runServer(
        ctx.tx,
        accountsRepository.create(ctx.userId, {
          name: String(row.name ?? ''),
          kind: String(row.kind ?? ''),
          currency: String(row.currency ?? 'EUR'),
          openingBalance: typeof row.openingBalance === 'number' ? row.openingBalance : 0,
          isArchived: Boolean(row.isArchived),
        }),
      )
      if (typeof row.id === 'string') {
        ctx.accountIdMap.set(row.id, created.id)
      }
      ctx.imported('accounts')
    }
  },
  category: async (ctx, rows) => {
    for (const row of rows) {
      const created = await runServer(
        ctx.tx,
        accountsRepository.createCategory(ctx.userId, {
          name: String(row.name ?? ''),
          kind: String(row.kind ?? ''),
          sortOrder: typeof row.sortOrder === 'number' ? row.sortOrder : 0,
          emoji: optionalString(row.emoji),
        }),
      )
      if (typeof row.id === 'string') {
        ctx.categoryIdMap.set(row.id, created.id)
      }
      ctx.imported('categories')
    }
  },
  transaction: async (ctx, rows) => {
    for (const row of rows) {
      const accountId = remapId(ctx.accountIdMap, row.accountId)
      if (!accountId) {
        ctx.skipped('transactions')
        continue
      }
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      const destinationAccountId = remapOptionalId(ctx.accountIdMap, row.destinationAccountId)
      if (categoryId === '__skip__' || destinationAccountId === '__skip__') {
        ctx.skipped('transactions')
        continue
      }
      await runServer(
        ctx.tx,
        transactionsRepository.create(ctx.userId, {
          accountId,
          destinationAccountId: destinationAccountId ?? null,
          categoryId: categoryId ?? null,
          type: String(row.type ?? ''),
          date: String(row.date ?? ''),
          description: typeof row.description === 'string' ? row.description : null,
          amount: typeof row.amount === 'number' ? row.amount : 0,
          currency: String(row.currency ?? 'EUR'),
          time: optionalString(row.time),
          declared: Boolean(row.declared),
          accountingMonth:
            Number.isInteger(row.accountingMonth) &&
            (row.accountingMonth as number) >= 1 &&
            (row.accountingMonth as number) <= 12
              ? (row.accountingMonth as number)
              : null,
          operation: await importOperation(ctx.tx, row.operation),
          externalId: optionalString(row.externalId),
          remoteOperation: isObject(row.remoteOperation)
            ? (row.remoteOperation as unknown as RemoteOperation)
            : null,
        }),
      )
      ctx.imported('transactions')
    }
  },
  subscription: async (ctx, rows) => {
    for (const row of rows) {
      const accountId = remapOptionalId(ctx.accountIdMap, row.accountId)
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      if (accountId === '__skip__' || categoryId === '__skip__') {
        ctx.skipped('subscriptions')
        continue
      }
      await runServer(
        ctx.tx,
        subscriptionsRepository.create(ctx.userId, {
          name: String(row.name ?? ''),
          accountId: accountId ?? null,
          categoryId: categoryId ?? null,
          amount: typeof row.amount === 'number' ? row.amount : 0,
          currency: String(row.currency ?? 'EUR'),
          startDate: typeof row.startDate === 'string' ? row.startDate : null,
          nextChargeDate: typeof row.nextChargeDate === 'string' ? row.nextChargeDate : null,
          frequency: String(row.frequency ?? 'monthly'),
          isActive: row.isActive === undefined ? true : Boolean(row.isActive),
        }),
      )
      ctx.imported('subscriptions')
    }
  },
  recurringRule: async (ctx, rows) => {
    for (const row of rows) {
      const accountId = remapOptionalId(ctx.accountIdMap, row.accountId)
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      const destinationAccountId = remapOptionalId(ctx.accountIdMap, row.destinationAccountId)
      if (
        accountId === '__skip__' ||
        categoryId === '__skip__' ||
        destinationAccountId === '__skip__'
      ) {
        ctx.skipped('recurringRules')
        continue
      }
      const created = await runServer(
        ctx.tx,
        recurringRulesRepository.create(ctx.userId, {
          name: String(row.name ?? ''),
          type: String(row.type ?? ''),
          accountId: accountId ?? null,
          destinationAccountId: destinationAccountId ?? null,
          categoryId: categoryId ?? null,
          amount: typeof row.amount === 'number' ? row.amount : 0,
          currency: String(row.currency ?? 'EUR'),
          frequency: String(row.frequency ?? 'monthly'),
          interval: typeof row.interval === 'number' ? row.interval : undefined,
          startDate: optionalString(row.startDate),
          endDate: optionalString(row.endDate),
          lastExecutionDate: optionalString(row.lastExecutionDate),
          nextRunDate: optionalString(row.nextRunDate),
          symbol: optionalString(row.symbol),
          side: optionalString(row.side),
          units: optionalNumber(row.units),
          unitPrice: optionalNumber(row.unitPrice),
          fee: optionalNumber(row.fee),
          time: optionalString(row.time),
          status: typeof row.status === 'string' ? row.status : undefined,
        }),
      )
      if (typeof row.id === 'string') {
        ctx.recurringRuleIdMap.set(row.id, created.id)
      }
      ctx.imported('recurringRules')
    }
  },
  pendingMovement: async (ctx, rows) => {
    for (const row of rows) {
      const recurringRuleId = remapId(ctx.recurringRuleIdMap, row.recurringRuleId)
      if (!recurringRuleId) {
        ctx.skipped('pendingMovements')
        continue
      }
      const accountId = remapOptionalId(ctx.accountIdMap, row.accountId)
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      const destinationAccountId = remapOptionalId(ctx.accountIdMap, row.destinationAccountId)
      if (
        accountId === '__skip__' ||
        categoryId === '__skip__' ||
        destinationAccountId === '__skip__'
      ) {
        ctx.skipped('pendingMovements')
        continue
      }
      const dueDate = String(row.dueDate ?? '')
      const accountingMonth = asMonth(row.accountingMonth)
      await runServer(
        ctx.tx,
        pendingMovementsRepository.create(ctx.userId, {
          recurringRuleId,
          accountId: accountId ?? null,
          destinationAccountId: destinationAccountId ?? null,
          categoryId: categoryId ?? null,
          amount: typeof row.amount === 'number' ? row.amount : 0,
          currency: String(row.currency ?? 'EUR'),
          dueDate,
          accountingMonth:
            accountingMonth && accountingMonth !== monthFromISO(dueDate) ? accountingMonth : null,
          type: optionalString(row.type),
          description: optionalString(row.description),
          symbol: optionalString(row.symbol),
          side: optionalString(row.side),
          units: optionalNumber(row.units),
          unitPrice: optionalNumber(row.unitPrice),
          fee: optionalNumber(row.fee),
          time: optionalString(row.time),
          // The client's own movement id, which the import keeps as the
          // new row's primary key, so it needs no remapping.
          transactionId: optionalString(row.transactionId),
          status: typeof row.status === 'string' ? row.status : undefined,
        }),
      )
      ctx.imported('pendingMovements')
    }
  },
  budgetEntry: async (ctx, rows) => {
    for (const row of rows) {
      const categoryId = remapId(ctx.categoryIdMap, row.categoryId)
      if (!categoryId) {
        ctx.skipped('budgetEntries')
        continue
      }
      await runServer(
        ctx.tx,
        budgetEntriesRepository.create(ctx.userId, {
          categoryId,
          year: typeof row.year === 'number' ? row.year : new Date().getFullYear(),
          month: typeof row.month === 'number' ? row.month : 1,
          amount: typeof row.amount === 'number' ? row.amount : 0,
          currency: String(row.currency ?? 'EUR'),
        }),
      )
      ctx.imported('budgetEntries')
    }
  },
  goal: async (ctx, rows) => {
    for (const row of rows) {
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      if (categoryId === '__skip__') {
        ctx.skipped('goals')
        continue
      }
      await runServer(
        ctx.tx,
        goalsRepository.create(ctx.userId, {
          key: String(row.key ?? ''),
          categoryId: categoryId ?? null,
          name: String(row.name ?? ''),
          targetYear: typeof row.targetYear === 'number' ? row.targetYear : null,
          targetMonth: typeof row.targetMonth === 'number' ? row.targetMonth : null,
          monthlyAmount: typeof row.monthlyAmount === 'number' ? row.monthlyAmount : null,
          targetAmount: typeof row.targetAmount === 'number' ? row.targetAmount : 0,
          currency: String(row.currency ?? 'EUR'),
        }),
      )
      ctx.imported('goals')
    }
  },
  contribution: async (ctx, rows) => {
    for (const row of rows) {
      const created = await runServer(
        ctx.tx,
        contributionsRepository.create(ctx.userId, {
          date: String(row.date ?? ''),
          amount: typeof row.amount === 'number' ? row.amount : 0,
          currency: String(row.currency ?? 'EUR'),
          portfolioDate: typeof row.portfolioDate === 'string' ? row.portfolioDate : null,
          portfolioValue: typeof row.portfolioValue === 'number' ? row.portfolioValue : null,
          flow: typeof row.flow === 'number' ? row.flow : null,
        }),
      )
      if (typeof row.id === 'string') {
        ctx.contributionIdMap.set(row.id, created.id)
      }
      ctx.imported('contributions')

      for (const allocation of asRows(row.allocations)) {
        const accountId = remapOptionalId(ctx.accountIdMap, allocation.accountId)
        if (accountId === '__skip__') {
          ctx.skipped('contributionAllocations')
          continue
        }
        await runServer(
          ctx.tx,
          contributionsRepository.createAllocation(ctx.userId, {
            contributionId: created.id,
            accountId: accountId ?? null,
            amount: typeof allocation.amount === 'number' ? allocation.amount : 0,
            currency: String(allocation.currency ?? 'EUR'),
          }),
        )
        ctx.imported('contributionAllocations')
      }
    }
  },
  userInstrument: async (ctx, rows) => {
    for (const row of rows) {
      if (typeof row.instrumentId !== 'string') {
        ctx.skipped('userInstruments')
        continue
      }
      const instrument = await runServer(ctx.tx, marketRepository.getInstrument(row.instrumentId))
      const configuration = quoteConfigurationSchema.safeParse(row.quoteConfig)
      if (!instrument && !configuration.success) {
        ctx.skipped('userInstruments')
        continue
      }
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      if (categoryId === '__skip__') {
        ctx.skipped('userInstruments')
        continue
      }
      await runServer(
        ctx.tx,
        marketRepository.createUserInstrument(ctx.userId, {
          instrumentId: row.instrumentId,
          categoryId: categoryId ?? null,
          alias:
            typeof row.alias === 'string' ? (ctx.accountIdMap.get(row.alias) ?? row.alias) : null,
          ...(configuration.success ? { quoteConfig: configuration.data } : {}),
        }),
      )
      ctx.imported('userInstruments')
    }
  },
  wealthSnapshot: async (ctx, rows) => {
    for (const row of rows) {
      const created = await runServer(
        ctx.tx,
        wealthRepository.create(ctx.userId, {
          snapshotDate: String(row.snapshotDate ?? ''),
          year: typeof row.year === 'number' ? row.year : new Date().getFullYear(),
          month: typeof row.month === 'number' ? row.month : 1,
        }),
      )
      if (typeof row.id === 'string') {
        ctx.wealthSnapshotIdMap.set(row.id, created.id)
      }
      ctx.imported('wealthSnapshots')

      for (const balance of asRows(row.balances)) {
        const accountId = remapOptionalId(ctx.accountIdMap, balance.accountId)
        if (accountId === '__skip__') {
          ctx.skipped('snapshotBalances')
          continue
        }
        await runServer(
          ctx.tx,
          wealthRepository.createBalance(ctx.userId, {
            snapshotId: created.id,
            accountId: accountId ?? null,
            balance: typeof balance.balance === 'number' ? balance.balance : 0,
            currency: String(balance.currency ?? 'EUR'),
          }),
        )
        ctx.imported('snapshotBalances')
      }
    }
  },
  stockeventsMapping: async (ctx, rows) => {
    for (const row of rows) {
      const categoryId = remapOptionalId(ctx.categoryIdMap, row.categoryId)
      if (categoryId === '__skip__') {
        ctx.skipped('stockeventsSymbolMappings')
        continue
      }
      await runServer(
        ctx.tx,
        stockeventsSymbolMappingsRepository.create(ctx.userId, {
          categoryId: categoryId ?? null,
          stockeventsSymbol: String(row.stockeventsSymbol ?? ''),
          sync: row.sync === 1 || row.sync === true,
          watchlistId: typeof row.watchlistId === 'string' ? row.watchlistId : null,
          hidden: row.hidden === 1 || row.hidden === true,
        }),
      )
      ctx.imported('stockeventsSymbolMappings')
    }
  },
  stockeventsCashEntry: async (ctx, rows) => {
    for (const row of rows) {
      const accountId = remapOptionalId(ctx.accountIdMap, row.accountId)
      if (accountId === '__skip__' || typeof row.watchlistId !== 'string' || !row.watchlistId) {
        ctx.skipped('stockeventsCashSyncEntries')
        continue
      }
      await runServer(
        ctx.tx,
        stockeventsCashMappingsRepository.upsertSyncEntry(ctx.userId, {
          contributionDate: String(row.contributionDate ?? ''),
          accountId: accountId ?? null,
          watchlistId: row.watchlistId,
          syncedAmount: typeof row.syncedAmount === 'number' ? row.syncedAmount : 0,
          currency: String(row.currency ?? 'EUR'),
        }),
      )
      ctx.imported('stockeventsCashSyncEntries')
    }
  },
}

export const POST: APIRoute = async ({ request, locals, url }) =>
  withApiErrorHandling('/api/data/import', async () => {
    const principal = requirePrincipal(locals)

    let body: Row
    try {
      const parsedBody = await request.json()
      if (!parsedBody || typeof parsedBody !== 'object') {
        return jsonResponse({ error: 'Payload de importación inválido.' }, 400)
      }
      body = parsedBody as Row
    } catch {
      return jsonResponse({ error: 'Cuerpo JSON inválido.' }, 400)
    }

    if (body.format !== undefined && body.format !== DATA_EXPORT_FORMAT) {
      return jsonResponse(
        {
          error:
            'El archivo no es una copia exportada desde esta versión. Exporta de nuevo desde Datos.',
        },
        400,
      )
    }

    const db = getDb(locals)
    const userId = principal.userId
    const replace = url?.searchParams.get('mode') === 'replace'

    const imported: Record<string, number> = {}
    const skipped: Record<string, number> = {}
    const bump = (record: Record<string, number>, key: string) => {
      record[key] = (record[key] ?? 0) + 1
    }

    const summary: ImportSummary = await runInTransaction(db, async (tx) => {
      const previousSettings = await runServer(tx, userSettingsRepository.get(userId))
      const onboarding = {
        onboardingPresented: previousSettings
          ? previousSettings.onboardingPresented === 1
          : optionalFlag((body.settings as Row | undefined)?.onboardingPresented),
        onboardingDismissed: previousSettings
          ? previousSettings.onboardingDismissed === 1
          : optionalFlag((body.settings as Row | undefined)?.onboardingDismissed),
        onboardingCompleted: previousSettings
          ? previousSettings.onboardingCompleted === 1
          : optionalFlag((body.settings as Row | undefined)?.onboardingCompleted),
        onboardingStep: previousSettings
          ? previousSettings.onboardingStep
          : optionalStep((body.settings as Row | undefined)?.onboardingStep),
        tourDesktopSeen: previousSettings
          ? previousSettings.tourDesktopSeen === 1
          : optionalFlag((body.settings as Row | undefined)?.tourDesktopSeen),
        tourMobileSeen: previousSettings
          ? previousSettings.tourMobileSeen === 1
          : optionalFlag((body.settings as Row | undefined)?.tourMobileSeen),
      }
      if (replace) {
        await runServer(tx, wipeUserData(userId))
      }
      const ctx: ImportContext = {
        tx,
        userId,
        categoryIdMap: new Map<string, string>(),
        accountIdMap: new Map<string, string>(),
        recurringRuleIdMap: new Map<string, string>(),
        wealthSnapshotIdMap: new Map<string, string>(),
        contributionIdMap: new Map<string, string>(),
        imported: (key) => bump(imported, key),
        skipped: (key) => bump(skipped, key),
      }

      // Registry collections, in registry (dependency) order.
      for (const entityType of SYNC_ENTITY_TYPES) {
        const collection = SYNC_ENTITY_REGISTRY[entityType].collection
        await IMPORT_ENTITY_ROWS[entityType](ctx, asRows(body[collection]))
      }

      // -- twrLiquidityAccounts (FK: accountId required; not a sync entity) ---
      for (const row of asRows(body.twrLiquidityAccounts)) {
        const accountId = remapId(ctx.accountIdMap, row.accountId)
        if (!accountId) {
          bump(skipped, 'twrLiquidityAccounts')
          continue
        }
        await runServer(
          tx,
          accountsRepository.createTwrLiquidityAccount(userId, {
            accountId,
            name: String(row.name ?? ''),
          }),
        )
        bump(imported, 'twrLiquidityAccounts')
      }

      // -- stockeventsCashMappings (not a sync entity) --------------------------
      for (const row of asRows((body as Row).stockeventsCashMappings)) {
        const accountId = remapOptionalId(ctx.accountIdMap, row.accountId)
        if (accountId === '__skip__') {
          bump(skipped, 'stockeventsCashMappings')
          continue
        }
        if (typeof row.watchlistId !== 'string' || !row.watchlistId) {
          bump(skipped, 'stockeventsCashMappings')
          continue
        }
        await runServer(
          tx,
          stockeventsCashMappingsRepository.upsertMapping(userId, {
            accountId: accountId ?? (typeof row.accountId === 'string' ? row.accountId : null),
            watchlistId: row.watchlistId,
          }),
        )
        bump(imported, 'stockeventsCashMappings')
      }

      // -- settings (singleton) ----------------------------------------------
      if (body.settings && typeof body.settings === 'object') {
        const settingsRow = body.settings as Row
        const existing = await runServer(tx, userSettingsRepository.get(userId))
        const patch = {
          ...onboarding,
          dashboardLayout:
            settingsRow.dashboardLayout === undefined
              ? undefined
              : parseDashboardLayout(settingsRow.dashboardLayout),
          investmentGrouping:
            settingsRow.investmentGrouping === undefined
              ? undefined
              : parseInvestmentGrouping(settingsRow.investmentGrouping),
          currency: typeof settingsRow.currency === 'string' ? settingsRow.currency : undefined,
          locale: typeof settingsRow.locale === 'string' ? settingsRow.locale : undefined,
          theme: typeof settingsRow.theme === 'string' ? settingsRow.theme : undefined,
          stockeventsEnabled: optionalFlag(settingsRow.stockeventsEnabled),
          stockeventsTradesToCash: optionalFlag(settingsRow.stockeventsTradesToCash),
        }
        if (existing) {
          await runServer(tx, userSettingsRepository.update(userId, patch))
        } else {
          await runServer(tx, userSettingsRepository.create(userId, patch))
        }
        bump(imported, 'settings')
      } else if (replace) {
        await runServer(tx, userSettingsRepository.create(userId, onboarding))
      }

      const { revision } = await runServer(tx, syncRepository.bumpRevision(userId))
      await runServer(
        tx,
        syncRepository.createChange(userId, {
          revision,
          entityType: 'reset',
          entityId: userId,
          changeType: 'update',
          payload: null,
        }),
      )

      return { imported, skipped }
    })

    return jsonResponse({ ok: true, ...summary }, 200)
  })

function asRows(value: unknown): Row[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((item): item is Row => Boolean(item) && typeof item === 'object')
}

function isObject(value: unknown): value is Row {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Settings flags travel as `0`/`1` from D1 or as booleans; anything else leaves the stored value. */
function optionalStep(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined
}

function optionalFlag(value: unknown): boolean | undefined {
  if (value === 1 || value === true) return true
  if (value === 0 || value === false) return false
  return undefined
}

/**
 * The exported operation of an investment movement. `instrumentId` points at
 * the global instrument catalogue, which a restore into another deployment
 * may not have: then the symbol alone is kept, as for an untracked ticker.
 */
async function importOperation(tx: Db, value: unknown): Promise<MovementOperationInput | null> {
  if (!isObject(value) || typeof value.side !== 'string') {
    return null
  }
  const instrument =
    typeof value.instrumentId === 'string'
      ? await runServer(tx, marketRepository.getInstrument(value.instrumentId))
      : undefined
  return {
    instrumentId: instrument?.id ?? null,
    symbol: optionalString(value.symbol),
    side: value.side,
    units: optionalNumber(value.units) ?? 0,
    unitPrice: optionalNumber(value.unitPrice) ?? 0,
    fee: optionalNumber(value.fee) ?? 0,
  }
}
