/**
 * The JSON backup of one user: what `GET /api/data/export` downloads and
 * `POST /api/data/import` puts back.
 */

import * as accountsRepository from '../../db/repositories/accounts'
import { isUniqueConstraintError, rejectedCommandMessage } from './sync/apply-command'
import { recordSyncChange } from './sync/record-change'
import { parseDashboardLayout } from '../dashboard-layout'
import { parseInvestmentGrouping } from '../../domain/investment/grouping-preference'
import { runServer } from './runtime'
import * as marketRepository from '../../db/repositories/market'
import * as rowIdentityRepository from '../../db/repositories/row-identity'
import type { VersionedTable } from '../../db/repositories/row-identity'
import * as stockeventsCashMappingsRepository from '../../db/repositories/stockevents-cash-mappings'
import * as userSettingsRepository from '../../db/repositories/user-settings'
import { RejectedRowError, runInTransaction, type Db } from '../../db/repositories/shared'
import { userSettings } from '../../db/schema'
import { DATA_EXPORT_FORMAT } from '../data-export-format'
import { UNDATED_OPENING_YEAR, yearInSpain } from '../../domain/accounts/opening-year'
import { wipeUserData } from '../../db/repositories/wipe-user-data'
import { marketKeyFor } from '../../domain/investment/symbol-matching'
import { isTrade } from '../../domain/transactions/movement-types'
import { isInvestmentSide } from '../../domain/model'
import {
  READ_MODEL_ENTITY_TYPES,
  READ_ONLY_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  operationExchangeSchema,
  type ReadModelEntityType,
} from './sync/command-schemas'
import { READ_ONLY_ENTITY_REGISTRY, SYNC_ENTITY_REGISTRY } from './sync/entity-registry'
import {
  asRows,
  hasUsableValues,
  instrumentTypeOf,
  isObject,
  isReadableRow,
  optionalString,
  pastInstant,
  stringOr,
  type BackupRefs,
  type BackupRow as Row,
} from './sync/backup-row'
import { readPrivateDataset } from './private-read'

/**
 * Reads the user's full private dataset. `integration_credentials` is never
 * part of it, encrypted or not.
 *
 * The rows come from the shared private read (`private-read.ts`); this only
 * adds the backup metadata and walks the entity registry (#619) for the
 * collections, applying each entry's `projectExportRow` hook where the backup
 * shape differs (a movement's `tradeDetail` travels as `operation`).
 * `twrLiquidityAccounts` and `stockeventsCashMappings` are not sync entities
 * and ride along as extras, like `settings`.
 */
export async function readBackup(db: Db, userId: string) {
  const privateData = await runServer(db, readPrivateDataset(userId))
  // The catalog rows the user's links and provider operations point at
  // travel as an extra collection (#622, #659): the references alone do not
  // say what an instrument is.
  const instrumentIds = [
    ...privateData.userInstruments.map((link) => link.instrumentId),
    ...privateData.providerOperations.flatMap((operation) =>
      operation.instrumentId ? [operation.instrumentId] : [],
    ),
  ]
  const instruments = await runServer(
    db,
    marketRepository.listInstrumentsByIds([...new Set(instrumentIds)]),
  )

  const projectRows = (
    rows: readonly unknown[],
    project?: (row: Record<string, unknown>) => Record<string, unknown>,
  ) => (project ? (rows as Array<Record<string, unknown>>).map((row) => project(row)) : rows)
  const entityCollections = Object.fromEntries([
    ...SYNC_ENTITY_TYPES.map((entityType) => {
      const entry = SYNC_ENTITY_REGISTRY[entityType]
      const rows = (privateData as unknown as Record<string, unknown>)[entry.collection] as Array<
        Record<string, unknown>
      >
      return [entry.collection, projectRows(rows, entry.projectExportRow)]
    }),
    ...READ_ONLY_ENTITY_TYPES.map((entityType) => {
      const entry = READ_ONLY_ENTITY_REGISTRY[entityType]
      return [
        entry.collection,
        (privateData as unknown as Record<string, unknown>)[entry.collection],
      ]
    }),
  ])

  return {
    format: DATA_EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    userId,
    settings: privateData.settings,
    ...entityCollections,
    instruments,
    twrLiquidityAccounts: privateData.twrLiquidityAccounts,
    stockeventsCashMappings: privateData.stockeventsCashMappings,
  }
}

const ENTITY_REGISTRY = { ...SYNC_ENTITY_REGISTRY, ...READ_ONLY_ENTITY_REGISTRY }

export interface ImportSummary {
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

/** The fields of an account, the only row that refuses the backup when one is not valid. */
const ACCOUNT_FIELD_LABEL: Readonly<Record<string, string>> = {
  name: 'El nombre',
  kind: 'El tipo de cuenta',
  openingBalance: 'El saldo inicial',
  openingYear: 'El año del saldo inicial',
}
const GOOD_ACCOUNT = { name: 'x', kind: 'cash', openingBalance: 0, openingYear: 2026 }

/** What stops an account from being restored: the field that would also spoil a good one. */
function accountFault(row: Row, input: unknown): string {
  const values = isObject(input) ? input : row
  const field = Object.keys(ACCOUNT_FIELD_LABEL).find((key) => {
    const probe = { ...GOOD_ACCOUNT, [key]: values[key] }
    return !hasUsableValues(probe) || !isReadableRow('account', probe)
  })
  return field
    ? `${ACCOUNT_FIELD_LABEL[field]} falta o no es válido.`
    : 'Le falta un dato o no es del tipo esperado.'
}

/** What the summary's `skipped` counts, by its key, in the user's words. */
const SKIPPED_LABEL: Readonly<Record<string, string>> = {
  ...Object.fromEntries([
    ...SYNC_ENTITY_TYPES.map((type) => [
      SYNC_ENTITY_REGISTRY[type].collection,
      COLLECTION_LABEL[type],
    ]),
    ...READ_ONLY_ENTITY_TYPES.map((type) => [
      READ_ONLY_ENTITY_REGISTRY[type].collection,
      COLLECTION_LABEL[type],
    ]),
  ]),
  contributionAllocations: 'repartos de aportaciones',
  snapshotBalances: 'saldos de patrimonio',
  twrLiquidityAccounts: 'cuentas de liquidez',
  stockeventsCashMappings: 'cuentas de Stock Events',
}

/** Every key of the backup that carries a list of rows. */
const BACKUP_COLLECTIONS: readonly string[] = [
  ...SYNC_ENTITY_TYPES.map((entityType) => SYNC_ENTITY_REGISTRY[entityType].collection),
  ...READ_ONLY_ENTITY_TYPES.map((entityType) => READ_ONLY_ENTITY_REGISTRY[entityType].collection),
  'instruments',
  'twrLiquidityAccounts',
  'stockeventsCashMappings',
]

/** The backup cannot be restored as it is; the caller's transaction must not keep anything of it. */
export class InvalidBackupError extends Error {}

/** Names the row at fault, when it is known which one is. */
function invalidRow(entityType: ReadModelEntityType, row: Row | null, reason: string) {
  const name = row
    ? [row.description ?? row.name, row.date ?? row.dueDate ?? row.snapshotDate]
        .filter((part) => typeof part === 'string' && part)
        .join(', ')
    : ''
  return new InvalidBackupError(
    `La copia tiene una fila no válida en ${COLLECTION_LABEL[entityType]}${name && ` (${name})`}: ${reason}`,
  )
}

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
    throw invalidRow(entityType, known ? row : null, reason)
  }
}

/**
 * Re-creates a backup for `userId`; the caller owns the transaction.
 *
 * Identity of the imported rows: with `replace`, a row the user still has
 * keeps its id, so what another device has not sent yet still finds it. Every
 * other row gets a new one: one deleted before (ADR 0001, a row is never
 * created twice under the same id), one from another user's backup, or any row
 * added without `replace`, which may already be there. References between rows
 * (`accountId`, `categoryId`, `recurringRuleId`…) are remapped from the
 * backup's ids to the ones here as each collection is inserted, in registry
 * order — which is also a valid dependency order. The shared instrument
 * catalog is found or created by (symbol, market) honouring the exported id (#622), and an occurrence's
 * `transactionId` is remapped to the imported movement (#656) instead of
 * keeping a dangling link. A row whose referenced parent was not in the
 * backup (or itself failed to import) is skipped and reported under
 * `skipped`, rather than failing the whole import, and so is a row the
 * bootstrap could not read back (an unknown `kind`, month 13) or whose figures
 * or dates are not such (`hasUsableValues`); a fulfilled occurrence survives
 * even when its rule was already deleted (#656). An account in that state
 * refuses the whole import instead: skipping it would take its movements along.
 *
 * A readable row that breaks a rule of its repository (a saving into an
 * account that is now an investment one) is not skipped: the whole import is
 * refused with an `InvalidBackupError` that names the row and the rule.
 *
 * How each collection's row is decoded lives in its registry entry
 * (`backup` in `entity-registry.ts`, #630), typed against the repository's
 * create input; this only keeps the id maps and delegates.
 * `instruments`, `twrLiquidityAccounts`, `stockeventsCashMappings` and
 * `settings` are not sync entities and are handled here.
 *
 * With `?mode=replace` the user's current rows are wiped first, in the same
 * transaction, so restoring a backup leaves exactly the backup — not the
 * backup appended to what was there. Without it the rows are added. The
 * restored rows go past every version there was, so a change or a deletion
 * another device based on the old ones meets a conflict (ADR 0003).
 *
 * `integration_credentials` is never accepted here — the export never
 * includes it, and this does not touch that repository.
 */
export async function restoreBackup(
  tx: Db,
  userId: string,
  body: Row,
  {
    replace,
    restoreId,
    onSkipped,
  }: {
    replace: boolean
    /** The client's name for this restore, to find it if the answer is lost. */
    restoreId?: string
    /** Told of each row left out; without `row`, it is a nested one. */
    onSkipped?: (collection: string, row?: Row) => void
  },
): Promise<ImportSummary> {
  // Read as empty, it would leave its rows out without a word.
  const notAList = BACKUP_COLLECTIONS.find(
    (collection) => body[collection] != null && !Array.isArray(body[collection]),
  )
  if (notAList) {
    throw new InvalidBackupError(`La copia no se puede leer: «${notAList}» debería ser una lista.`)
  }

  // Until #627 the link carried its instrument, opening units included, in
  // `quoteConfig`, which nothing reads now: they would be lost without a word.
  if (asRows(body.userInstruments).some((row) => 'quoteConfig' in row)) {
    throw new InvalidBackupError(
      'El archivo es una copia del 14 de diciembre de 2026 o anterior, que ya no se puede importar sin perder títulos. Exporta de nuevo desde Datos.',
    )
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
    throw new InvalidBackupError(
      `La copia contiene ${unknownSides.length} movimiento(s) con un lado de operación desconocido («${unknownSides[0]}»). Exporta de nuevo desde una versión compatible o corrige la copia.`,
    )
  }

  // Without its exchange, the price would be read in the wrong currency (#694).
  const invalidExchanges = asRows(body.transactions).filter(({ operation, currency }) => {
    if (!isObject(operation) || operation.exchange == null) return false
    const exchange = operationExchangeSchema.safeParse(operation.exchange)
    return !exchange.success || exchange.data.currency === stringOr(currency, 'EUR')
  })
  if (invalidExchanges.length > 0) {
    throw new InvalidBackupError(
      `La copia contiene ${invalidExchanges.length} operación(es) con un cambio de divisa no válido. Corrige la copia y vuelve a importarla.`,
    )
  }

  const imported: Record<string, number> = {}
  const skipped: Record<string, number> = {}
  const bump = (record: Record<string, number>, key: string) => {
    record[key] = (record[key] ?? 0) + 1
  }
  const skip = (key: string, row?: Row) => {
    bump(skipped, key)
    onSkipped?.(key, row)
  }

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
  // The ids the user's rows leave free, per entity: only those can be kept.
  const ownIds = new Map<ReadModelEntityType, Set<string>>()
  const pastVersions = new Map<VersionedTable, number>()
  if (replace) {
    const identitiesOf = async (table: VersionedTable) => {
      const rows = await runServer(tx, rowIdentityRepository.listIdentities(userId, table))
      if (rows.length > 0) {
        pastVersions.set(table, 1 + rows.reduce((max, { version }) => Math.max(max, version), 0))
      }
      return new Set(rows.map(({ id }) => id))
    }
    for (const entityType of READ_MODEL_ENTITY_TYPES) {
      ownIds.set(entityType, await identitiesOf(ENTITY_REGISTRY[entityType].table))
    }
    await identitiesOf(userSettings)
    await runServer(tx, wipeUserData(userId))
  }
  /** The row's own id if the user had it, once: a backup may repeat it. */
  const keptId = (entityType: ReadModelEntityType, { id }: Row) =>
    typeof id === 'string' && ownIds.get(entityType)?.delete(id) ? id : undefined
  // Id in the backup → id here, per entity.
  const idMaps = new Map<ReadModelEntityType, Map<string, string>>(
    READ_MODEL_ENTITY_TYPES.map((entityType) => [entityType, new Map<string, string>()]),
  )
  const newId = (entityType: ReadModelEntityType, oldId: unknown) =>
    typeof oldId === 'string' ? idMaps.get(entityType)?.get(oldId) : undefined
  const exportedAt = pastInstant(body.exportedAt)
  const refs: BackupRefs = {
    id: newId,
    optionalId: (entityType, oldId) =>
      oldId === undefined || oldId === null ? null : newId(entityType, oldId),
    year: exportedAt ? yearInSpain(exportedAt) : UNDATED_OPENING_YEAR,
    instruments: new Map<string, string>(),
    imported: (key) => bump(imported, key),
    skipped: (key) => skip(key),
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
        name: optionalString(row.name),
        currency: optionalString(row.currency) || 'EUR',
      }),
    )
    if (typeof row.id === 'string') refs.instruments.set(row.id, created.id)
  }

  // Registry collections, in registry (dependency) order: each entry
  // decodes and restores its own rows; the import records their ids.
  for (const entityType of SYNC_ENTITY_TYPES) {
    const { collection, backup } = SYNC_ENTITY_REGISTRY[entityType]
    const pending: { row: Row; input: never }[] = []
    const restored = (row: Row, created: { id: string }) => {
      if (typeof row.id === 'string') idMaps.get(entityType)?.set(row.id, created.id)
      bump(imported, collection)
    }
    for (const row of asRows(body[collection])) {
      const input = hasUsableValues(row) ? await runServer(tx, backup.decode(row, refs)) : null
      if (!input || !isReadableRow(entityType, input)) {
        if (entityType === 'account') {
          throw invalidRow(entityType, row, accountFault(row, input))
        }
        skip(collection, row)
      } else if (backup.restoreMany) {
        pending.push({ row, input: { ...input, id: keptId(entityType, row) } as never })
      } else {
        const identified = { ...input, id: keptId(entityType, row) } as never
        const created = await restoreRows(entityType, [row], () =>
          runServer(tx, backup.restore(userId, identified, refs)),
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
        skip(collection, row)
        continue
      }
      const identified = { ...input, id: keptId(entityType, row) } as never
      const created = await restoreRows(entityType, [row], () =>
        runServer(tx, backup.restore(userId, identified, refs)),
      )
      if (typeof row.id === 'string') idMaps.get(entityType)?.set(row.id, created.id)
      bump(imported, collection)
    }
  }

  // -- twrLiquidityAccounts (FK: accountId required; not a sync entity) ---
  for (const row of asRows(body.twrLiquidityAccounts)) {
    const accountId = refs.id('account', row.accountId)
    if (!accountId) {
      skip('twrLiquidityAccounts', row)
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
      skip('stockeventsCashMappings', row)
      continue
    }
    if (typeof row.watchlistId !== 'string' || !row.watchlistId) {
      skip('stockeventsCashMappings', row)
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
      stockeventsImportedTrades: optionalFlag(settingsRow.stockeventsImportedTrades),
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

  // What came back was executed before now: none of it is to be sent to Stock Events.
  await runServer(tx, userSettingsRepository.restartImportedTrades(userId))

  for (const [table, version] of pastVersions) {
    await runServer(tx, rowIdentityRepository.setVersion(userId, table, version))
  }

  await runServer(
    tx,
    recordSyncChange(userId, {
      entityType: 'reset',
      entityId: userId,
      changeType: 'update',
      payload: restoreId,
    }),
  )

  return { imported, skipped }
}

/** Undoes the rehearsal once it has gone well. */
class RehearsalDone extends Error {}

/**
 * A row no screen lists, so leaving it out takes nothing the user can see: a
 * recurring purchase, or an occurrence of one that is no longer waiting (old
 * ones may lack their account), and what Stock Events' cash keeps of an
 * account already deleted.
 */
function isUnseen(collection: string, row: Row, tradeRuleIds: ReadonlySet<unknown>): boolean {
  const type = optionalString(row.type)
  if (collection === 'recurringRules') return isTrade(type)
  if (collection === 'stockeventsCashSyncEntries' || collection === 'stockeventsCashMappings') {
    return true
  }
  return (
    collection === 'pendingMovements' &&
    row.status !== 'pending' &&
    (isTrade(type) || tradeRuleIds.has(row.recurringRuleId))
  )
}

/**
 * Throws `InvalidBackupError` if the backup of what the user has now could not
 * be imported again, or would lose something the user can see on the way. It restores
 * it for real, over their data, in a transaction that is always undone.
 */
export async function assertBackupRestorable(db: Db, userId: string): Promise<void> {
  await runInTransaction(db, async (tx) => {
    // Through JSON, as the file goes.
    const backup = JSON.parse(JSON.stringify(await readBackup(tx, userId))) as Row
    const tradeRuleIds = new Set(
      asRows(backup.recurringRules)
        .filter(({ type }) => isTrade(optionalString(type)))
        .map(({ id }) => id),
    )
    const lost = new Map<string, number>()
    await restoreBackup(tx, userId, backup, {
      replace: true,
      onSkipped: (collection, row) => {
        if (row && isUnseen(collection, row, tradeRuleIds)) return
        lost.set(collection, (lost.get(collection) ?? 0) + 1)
      },
    })
    if (lost.size > 0) {
      const missing = [...lost].map(([key, count]) => `${SKIPPED_LABEL[key]} (${count})`)
      throw new InvalidBackupError(
        `La copia no podría devolverte todo. Faltaría: ${missing.join(', ')}.` +
          (lost.has('pendingMovements') ? ' Confírmalos o sáltalos antes.' : ''),
      )
    }
    throw new RehearsalDone()
  }).catch((error: unknown) => {
    if (!(error instanceof RehearsalDone)) throw error
  })
}

/** Settings flags travel as `0`/`1` from the database or as booleans; anything else leaves the stored value. */
function optionalStep(value: unknown): number | undefined {
  return Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined
}

function optionalFlag(value: unknown): boolean | undefined {
  if (value === 1 || value === true) return true
  if (value === 0 || value === false) return false
  return undefined
}
