/**
 * `POST /api/data/import` — accepts the same shape `GET
 * /api/data/export` produces (every collection optional) and re-creates it
 * for the authenticated user, inside one transaction.
 *
 * Identity of the imported rows: repositories accept the client's own id
 * (ADR 0001), but the import does not reuse the backup's ids. Every row gets
 * a new one, so the same backup can be added to an account that already
 * holds it (without `?mode=replace`) and restored into another user without
 * colliding. References between rows (`accountId`, `categoryId`,
 * `recurringRuleId`…) are remapped from the backup's old ids to the new ones
 * as each collection is inserted, in registry order — which is also a valid
 * dependency order. The shared instrument catalog is found or created by
 * (symbol, market) honouring the exported id (#622), and an occurrence's
 * `transactionId` is remapped to the imported movement (#656) instead of
 * keeping a dangling link. A row whose referenced parent was not in the
 * backup (or itself failed to import) is skipped and reported under
 * `skipped`, rather than failing the whole import, and so is a row the
 * bootstrap could not read back (an unknown `kind`, month 13); a fulfilled occurrence
 * survives even when its rule was already deleted (#656).
 *
 * A readable row that breaks a rule of its repository (a saving into an
 * account that is now an investment one) is not skipped: the whole import is
 * undone and refused with a 400 that names the row and the rule.
 *
 * How each collection's row is decoded lives in its registry entry
 * (`backup` in `entity-registry.ts`, #630), typed against the repository's
 * create input; this route only keeps the id maps and delegates.
 * `instruments`, `twrLiquidityAccounts`, `stockeventsCashMappings` and
 * `settings` are not sync entities and are handled here.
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
import {
  isUniqueConstraintError,
  rejectedCommandMessage,
} from '../../../lib/server/sync/apply-command'
import { recordSyncChange } from '../../../lib/server/sync/record-change'
import { parseDashboardLayout } from '../../../lib/dashboard-layout'
import { parseInvestmentGrouping } from '../../../lib/investment-grouping'
import { runServer } from '../../../lib/server/runtime'
import * as marketRepository from '../../../db/repositories/market'
import * as stockeventsCashMappingsRepository from '../../../db/repositories/stockevents-cash-mappings'
import * as userSettingsRepository from '../../../db/repositories/user-settings'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { RejectedRowError, runInTransaction } from '../../../db/repositories/shared'
import { DATA_EXPORT_FORMAT } from '../../../lib/data-export-format'
import { wipeUserData } from '../../../db/repositories/wipe-user-data'
import { marketKeyFor } from '../../../domain/investment/symbol-matching'
import { isInvestmentSide } from '../../../scripts/types'
import {
  READ_MODEL_ENTITY_TYPES,
  READ_ONLY_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  operationExchangeSchema,
  type ReadModelEntityType,
} from '../../../lib/server/sync/command-schemas'
import {
  READ_ONLY_ENTITY_REGISTRY,
  SYNC_ENTITY_REGISTRY,
} from '../../../lib/server/sync/entity-registry'
import {
  asRows,
  instrumentTypeOf,
  isObject,
  isReadableRow,
  optionalString,
  stringOr,
  type BackupRefs,
  type BackupRow as Row,
} from '../../../lib/server/sync/backup-row'

interface ImportSummary {
  imported: Record<string, number>
  skipped: Record<string, number>
}

const COLLECTION_LABEL: Record<ReadModelEntityType, string> = {
  account: 'cuentas',
  category: 'categorías',
  transaction: 'movimientos',
  subscription: 'suscripciones',
  recurringRule: 'reglas recurrentes',
  pendingMovement: 'movimientos por confirmar',
  budgetEntry: 'presupuesto',
  goal: 'objetivos',
  contribution: 'aportaciones',
  userInstrument: 'activos',
  wealthSnapshot: 'patrimonio',
  stockeventsMapping: 'símbolos de Stock Events',
  stockeventsCashEntry: 'efectivo de Stock Events',
  integrationConnection: 'integraciones',
  providerOperation: 'operaciones de una integración',
  movementLink: 'vínculos de una integración',
}

/** The backup cannot be restored as it is; thrown inside the transaction so nothing of it stays. */
class InvalidBackupError extends Error {}

/** Restores rows of one collection, naming the one that breaks a rule. */
async function restoreRows<A>(
  entityType: ReadModelEntityType,
  rows: readonly Row[],
  restore: () => Promise<A>,
): Promise<A> {
  try {
    return await restore()
  } catch (error) {
    const reason =
      rejectedCommandMessage(error) ??
      (isUniqueConstraintError(error) ? 'Está repetida o le falta un dato obligatorio.' : null)
    if (reason === null) throw error
    const row = error instanceof RejectedRowError ? rows[error.index] : rows[0]
    const known = error instanceof RejectedRowError || rows.length === 1
    const name = known
      ? [row.description ?? row.name, row.date ?? row.dueDate ?? row.snapshotDate]
          .filter((part) => typeof part === 'string' && part)
          .join(', ')
      : ''
    throw new InvalidBackupError(
      `La copia tiene una fila no válida en ${COLLECTION_LABEL[entityType]}${name && ` (${name})`}: ${reason} No se ha importado nada.`,
    )
  }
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

    // An operation with an unknown side cannot be imported or skipped
    // silently (#623): the movement would vanish from the backup. The whole
    // import is rejected before anything is written, with the side named.
    const unknownSides = asRows(body.transactions)
      .map((row) =>
        isObject(row.operation) &&
        typeof row.operation.side === 'string' &&
        !isInvestmentSide(row.operation.side)
          ? row.operation.side
          : null,
      )
      .filter((side): side is string => side !== null)
    if (unknownSides.length > 0) {
      return jsonResponse(
        {
          error: `La copia contiene ${unknownSides.length} movimiento(s) con un lado de operación desconocido («${unknownSides[0]}»): no se ha importado nada. Exporta de nuevo desde una versión compatible o corrige la copia.`,
        },
        400,
      )
    }

    // Without its exchange, the price would be read in the wrong currency (#694).
    const invalidExchanges = asRows(body.transactions).filter(({ operation, currency }) => {
      if (!isObject(operation) || operation.exchange == null) return false
      const exchange = operationExchangeSchema.safeParse(operation.exchange)
      return !exchange.success || exchange.data.currency === stringOr(currency, 'EUR')
    })
    if (invalidExchanges.length > 0) {
      return jsonResponse(
        {
          error: `La copia contiene ${invalidExchanges.length} operación(es) con un cambio de divisa no válido: no se ha importado nada. Corrige la copia y vuelve a importarla.`,
        },
        400,
      )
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

    const summary: ImportSummary | InvalidBackupError = await runInTransaction(db, async (tx) => {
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
      // Old id in the backup → new id, per entity.
      const idMaps = new Map<ReadModelEntityType, Map<string, string>>(
        READ_MODEL_ENTITY_TYPES.map((entityType) => [entityType, new Map<string, string>()]),
      )
      const newId = (entityType: ReadModelEntityType, oldId: unknown) =>
        typeof oldId === 'string' ? idMaps.get(entityType)?.get(oldId) : undefined
      const refs: BackupRefs = {
        id: newId,
        optionalId: (entityType, oldId) =>
          oldId === undefined || oldId === null ? null : newId(entityType, oldId),
        instruments: new Map<string, string>(),
        imported: (key) => bump(imported, key),
        skipped: (key) => bump(skipped, key),
      }

      // The catalog the export carried (#622): shared rows, found-or-created
      // by identity before any movement points at them.
      for (const row of asRows(body.instruments)) {
        if (typeof row.symbol !== 'string' || !row.symbol) continue
        const type = instrumentTypeOf(row)
        const created = await runServer(
          tx,
          marketRepository.findOrCreateInstrument({
            id: typeof row.id === 'string' ? row.id : undefined,
            symbol: row.symbol,
            market: marketKeyFor(optionalString(row.market), type),
            type,
            provider: optionalString(row.provider),
            quoteSymbol: optionalString(row.quoteSymbol),
            currency: optionalString(row.currency) || 'EUR',
          }),
        )
        if (typeof row.id === 'string') refs.instruments.set(row.id, created.id)
      }

      // Registry collections, in registry (dependency) order: each entry
      // decodes and restores its own rows; the import records the new ids.
      for (const entityType of SYNC_ENTITY_TYPES) {
        const { collection, backup } = SYNC_ENTITY_REGISTRY[entityType]
        const pending: { row: Row; input: never }[] = []
        const restored = (row: Row, created: { id: string }) => {
          if (typeof row.id === 'string') idMaps.get(entityType)?.set(row.id, created.id)
          bump(imported, collection)
        }
        for (const row of asRows(body[collection])) {
          const input = await runServer(tx, backup.decode(row, refs))
          if (!input || !isReadableRow(entityType, input)) {
            bump(skipped, collection)
          } else if (backup.restoreMany) {
            pending.push({ row, input: input as never })
          } else {
            const created = await restoreRows(entityType, [row], () =>
              runServer(tx, backup.restore(userId, input as never, refs)),
            )
            restored(row, created)
          }
        }
        const { restoreMany } = backup
        if (restoreMany && pending.length > 0) {
          const rows = pending.map(({ row }) => row)
          const inputs = pending.map(({ input }) => input)
          const created = await restoreRows(entityType, rows, () =>
            runServer(tx, restoreMany(userId, inputs)),
          )
          pending.forEach(({ row }, index) => restored(row, created[index]))
        }
      }

      // Read-only integration collections after their dependencies (#659):
      // connections → provider operations → movement links.
      for (const entityType of READ_ONLY_ENTITY_TYPES) {
        const { collection, backup } = READ_ONLY_ENTITY_REGISTRY[entityType]
        for (const row of asRows(body[collection])) {
          const input = await runServer(tx, backup.decode(row, refs))
          if (!input || !isReadableRow(entityType, input)) {
            bump(skipped, collection)
            continue
          }
          const created = await restoreRows(entityType, [row], () =>
            runServer(tx, backup.restore(userId, input as never, refs)),
          )
          if (typeof row.id === 'string') idMaps.get(entityType)?.set(row.id, created.id)
          bump(imported, collection)
        }
      }

      // -- twrLiquidityAccounts (FK: accountId required; not a sync entity) ---
      for (const row of asRows(body.twrLiquidityAccounts)) {
        const accountId = refs.id('account', row.accountId)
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
        const accountId = refs.optionalId('account', row.accountId)
        if (accountId === undefined) {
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
            accountId,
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

      await runServer(
        tx,
        recordSyncChange(userId, {
          entityType: 'reset',
          entityId: userId,
          changeType: 'update',
        }),
      )

      return { imported, skipped }
    }).catch((error: unknown) => {
      if (error instanceof InvalidBackupError) return error
      throw error
    })
    if (summary instanceof InvalidBackupError) {
      return jsonResponse({ error: summary.message }, 400)
    }

    return jsonResponse({ ok: true, ...summary }, 200)
  })

/** Settings flags travel as `0`/`1` from the database or as booleans; anything else leaves the stored value. */
function optionalStep(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined
}

function optionalFlag(value: unknown): boolean | undefined {
  if (value === 1 || value === true) return true
  if (value === 0 || value === false) return false
  return undefined
}
