/**
 * The client's read model: the server's rows as this device holds them, plus
 * the only two ways they change on the way to the UI (#605).
 *
 * - `applyRemoteChanges` folds in changes the server sent (a pull, or the
 *   confirmed rows of a sent batch) and advances the revision only after
 *   every change could be represented.
 * - `applyPendingCommands` overlays the commands still waiting in the outbox
 *   onto that model, in queue order, so what you see matches what you did —
 *   a `create` as a row, an `update` as a patched row, a `remove` as a
 *   missing one — and a reload offline keeps showing them.
 *
 * Every row is decoded once, on entry, by the per-entity schema of the
 * shared registry (`entityRowValidators` in `command-schemas.ts`, #620):
 * network bootstrap, remote changes and the IndexedDB cache all pass
 * through the same decoders, so the model only ever holds typed entities
 * in their `State` naming. Both operations address entities through the
 * single `SYNC_COLLECTIONS` map. This module is the seam a second adapter
 * (the demo, #606) plugs into: it supplies a model and a queue, and these
 * operations do the rest.
 */

import { Schema } from 'effect'

import { validator } from '../schema'
import {
  NATURAL_KEYS,
  READ_MODEL_COLLECTIONS,
  READ_MODEL_ENTITY_TYPES,
  SYNC_COLLECTIONS as REGISTRY_COLLECTIONS,
  SYNC_ENTITY_TYPES,
  catalogInstrumentDecodedValidator,
  catalogInstrumentRowValidator,
  entityDecodedValidators,
  entityRowValidators,
  readOnlyEntityDecodedValidators,
  readOnlyEntityRowValidators,
  settingsDecodedValidator,
  settingsRowValidator,
  transactionOperationSchema,
  type DecodedCatalogInstrument,
  type DecodedSettings,
  type ReadModelEntityType,
  type ReadOnlyEntityType,
  type SyncCommandInput,
  type SyncEntityType,
} from '../server/sync/command-schemas'
import { flattenOperation, OPERATION_FLAT_FIELDS } from '../../domain/transactions/operation'
import { applyBalanceChanges, type BalanceChange } from '../../domain/wealth/snapshots'
import type { State } from '../../domain/model'
import type { SyncBootstrap } from './state-projection'

/** Collection per entity, from the shared entity registry (#619) — never a parallel list. */
export const SYNC_COLLECTIONS = REGISTRY_COLLECTIONS satisfies Record<
  SyncEntityType,
  keyof SyncBootstrap
>

/**
 * Where each entity lands in the projected `State` (#626 review): derived
 * from the registry's collections, with only the four shapes the projection
 * renames or nests overridden. The one entity→collection map — no module
 * keeps its own per-entity cascade of collection names.
 */
const STATE_COLLECTION_OVERRIDES: Partial<Record<SyncEntityType, (state: State) => unknown[]>> = {
  budgetEntry: (state) => state.budgetCells,
  userInstrument: (state) => state.instruments,
  stockeventsMapping: (state) => state.stockEvents.symbolMappings,
  stockeventsCashEntry: (state) => state.stockEvents.cashSyncEntries ?? [],
}
export const STATE_COLLECTIONS: Record<SyncEntityType, (state: State) => unknown[]> =
  Object.fromEntries(
    SYNC_ENTITY_TYPES.map((entityType) => [
      entityType,
      STATE_COLLECTION_OVERRIDES[entityType] ??
        ((state: State) =>
          (state as unknown as Record<string, unknown>)[SYNC_COLLECTIONS[entityType]] ?? []),
    ]),
  ) as Record<SyncEntityType, (state: State) => unknown[]>

/**
 * Version of the decoded read-model shape the cache stores (#620; bumped by
 * #623 when the decoded movement flattened its operation, by the #626 review
 * when the catalog instrument decoded `assetClass` to `type`, by #659 when
 * the read-only integration collections joined the bootstrap, by #654 when
 * recurring templates replaced their loose `symbol` with the catalog
 * `instrumentId`, by #656 when occurrences gained nullable historical rule
 * ids and their rule snapshot, by #661 when the transaction's provider
 * fields were removed in favour of generic provenance links, by #694 when
 * an operation gained the exchange its price and fee are read with, and when
 * a Stock Events mapping gained its instrument). A cache written
 * by another shape version is discarded whole (bootstrap and
 * per-entity stores, never the outbox) and the next sync is a full one.
 */
export const READ_MODEL_SHAPE_VERSION = 8

export interface RemoteChange {
  revision?: number
  entityType: string
  entityId: string
  changeType: string
  payload: string | null
  /** When the server recorded it. */
  createdAt?: string
}

const nonEmptyString = Schema.String.check(Schema.isMinLength(1))
const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const cashMappingRow = Schema.Struct({
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  watchlistId: Schema.String,
})
const cashMappingValidator = validator(cashMappingRow, { onExcessProperty: 'ignore' })
const twrLiquidityAccountValidator = validator(
  Schema.Struct({
    id: Schema.optional(Schema.String),
    accountId: nonEmptyString,
    name: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  { onExcessProperty: 'ignore' },
)
/** Bootstrap-only extras that are not sync entities (cash mappings live here). */
export type DecodedCashMappingRow = Schema.Schema.Type<typeof cashMappingRow>

const remoteChangeShape = validator(
  Schema.Struct({
    revision: Schema.optional(nonNegativeInt),
    entityType: nonEmptyString,
    entityId: Schema.String,
    changeType: nonEmptyString,
    payload: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  { onExcessProperty: 'ignore' },
)
/**
 * Top-level wire shape only: which collections there are. Every row is then
 * decoded, and rejected if it is not one, by its entity schema.
 */
const bootstrapShape = validator(
  Schema.Struct({
    revision: nonNegativeInt,
    settings: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    ...Object.fromEntries(
      Object.values(READ_MODEL_COLLECTIONS).map((collection) => [
        collection,
        Schema.Array(Schema.Unknown),
      ]),
    ),
    instruments: Schema.optional(Schema.Array(Schema.Unknown)),
    twrLiquidityAccounts: Schema.optional(Schema.Array(Schema.Unknown)),
    stockeventsCashMappings: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
  { onExcessProperty: 'ignore' },
)

function validatorFor(
  entityType: ReadModelEntityType,
  fromCache: boolean,
): { safeParse(input: unknown): { success: true; data: unknown } | { success: false } } {
  if ((SYNC_ENTITY_TYPES as readonly string[]).includes(entityType)) {
    const type = entityType as SyncEntityType
    return (fromCache ? entityDecodedValidators[type] : entityRowValidators[type]) as never
  }
  const type = entityType as ReadOnlyEntityType
  return (
    fromCache ? readOnlyEntityDecodedValidators[type] : readOnlyEntityRowValidators[type]
  ) as never
}

function decodeRows(
  entityType: ReadModelEntityType,
  rows: unknown[],
  fromCache: boolean,
): unknown[] {
  return rows.map((row) => {
    const parsed = validatorFor(entityType, fromCache).safeParse(row)
    if (!parsed.success) throw new Error('invalid row')
    return parsed.data
  })
}

function decodeCashMappings(rows: unknown[]): DecodedCashMappingRow[] {
  return rows.map((row) => {
    const parsed = cashMappingValidator.safeParse(row)
    if (!parsed.success) throw new Error('invalid row')
    return { accountId: parsed.data.accountId ?? null, watchlistId: parsed.data.watchlistId }
  })
}

function decodeCatalog(rows: unknown[], fromCache: boolean): DecodedCatalogInstrument[] {
  const catalogValidator = fromCache
    ? catalogInstrumentDecodedValidator
    : catalogInstrumentRowValidator
  return rows.map((row) => {
    const parsed = catalogValidator.safeParse(row)
    if (!parsed.success) throw new Error('invalid row')
    return parsed.data as DecodedCatalogInstrument
  })
}

function parseModel(input: unknown, fromCache: boolean): SyncBootstrap {
  const invalid = fromCache
    ? 'La caché guardada no es válida.'
    : 'El bootstrap recibido no es válido.'
  if (!bootstrapShape.safeParse(input).success) throw new Error(invalid)
  const wire = input as Record<string, unknown>
  try {
    let settings: DecodedSettings | null = null
    if (wire.settings !== null) {
      const parsedSettings = (
        fromCache ? settingsDecodedValidator : settingsRowValidator
      ).safeParse(wire.settings)
      if (!parsedSettings.success) throw new Error(invalid)
      settings = parsedSettings.data
    }
    const collections = Object.fromEntries(
      READ_MODEL_ENTITY_TYPES.map((entityType) => {
        const collection = READ_MODEL_COLLECTIONS[entityType]
        return [collection, decodeRows(entityType, wire[collection] as unknown[], fromCache)]
      }),
    )
    const model = {
      revision: wire.revision as number,
      settings,
      ...collections,
    } as SyncBootstrap
    if (wire.instruments !== undefined) {
      model.instruments = decodeCatalog(wire.instruments as unknown[], fromCache)
    }
    if (wire.twrLiquidityAccounts !== undefined) {
      model.twrLiquidityAccounts = (wire.twrLiquidityAccounts as unknown[]).map((row) => {
        const parsed = twrLiquidityAccountValidator.safeParse(row)
        if (!parsed.success) throw new Error(invalid)
        return parsed.data
      })
    }
    if (wire.stockeventsCashMappings !== undefined) {
      model.stockeventsCashMappings = decodeCashMappings(wire.stockeventsCashMappings as unknown[])
    }
    return model
  } catch {
    throw new Error(invalid)
  }
}

/**
 * Validates and decodes a bootstrap payload as it enters the read model;
 * throws when a row does not decode to its entity's shape.
 */
export function parseSyncBootstrap(input: unknown): SyncBootstrap {
  return parseModel(input, false)
}

/**
 * Validates a read model already decoded once and read back from the cache,
 * against the same per-entity target schemas; throws when it is not one.
 */
export function parseCachedReadModel(input: unknown): SyncBootstrap {
  return parseModel(input, true)
}

function parseRemoteChange(change: unknown): RemoteChange {
  const parsed = remoteChangeShape.safeParse(change)
  if (!parsed.success) throw new Error('Cambio remoto inválido.')
  return { ...parsed.data, payload: parsed.data.payload ?? null }
}

function parseJsonPayload(payload: string | null, invalidMessage: string): unknown {
  try {
    return JSON.parse(payload ?? 'null') as unknown
  } catch {
    throw new Error(invalidMessage)
  }
}

function parseEntityPayload(change: RemoteChange, entityType: ReadModelEntityType): unknown {
  const parsed = parseJsonPayload(change.payload, 'Entidad remota inválida.')
  const decoded = validatorFor(entityType, false).safeParse(parsed)
  if (!decoded.success) throw new Error('Entidad remota inválida.')
  if ((decoded.data as { id: string }).id !== change.entityId) {
    throw new Error('Entidad remota inválida.')
  }
  return decoded.data
}

export function emptyReadModel(): SyncBootstrap {
  const collections = Object.fromEntries(
    Object.values(READ_MODEL_COLLECTIONS).map((collection) => [collection, []]),
  )
  return { revision: 0, settings: null, ...collections } as SyncBootstrap
}

const sameContent = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right)

/** Whether both models hold the very same rows, whatever their revision. */
export function holdsSameRows(left: SyncBootstrap, right: SyncBootstrap): boolean {
  return (Object.keys(right) as Array<keyof SyncBootstrap>).every(
    (key) => key === 'revision' || left[key] === right[key],
  )
}

/**
 * Advances the projection only after every change can be represented. A change that brings
 * nothing new (this device's own, coming back) leaves its collection as the same object.
 */
export function applyRemoteChanges(
  model: SyncBootstrap,
  changes: RemoteChange[],
  revision: number,
): SyncBootstrap {
  const validated = changes.map(parseRemoteChange)
  let next = { ...model }
  for (const change of validated) {
    if (change.entityType === 'userSettings') {
      const parsed = parseJsonPayload(change.payload, 'Ajustes remotos inválidos.')
      const decoded = settingsRowValidator.safeParse(parsed)
      if (!decoded.success || Array.isArray(parsed)) {
        throw new Error('Ajustes remotos inválidos.')
      }
      const settings = decoded.data
      if ((settings.version ?? 0) < (next.settings?.version ?? 0)) continue
      const merged = {
        settings: { ...next.settings, ...settings },
        twrLiquidityAccounts: settings.twrLiquidityAccounts
          ? [...settings.twrLiquidityAccounts]
          : next.twrLiquidityAccounts,
        stockeventsCashMappings: settings.stockeventsCashMappings
          ? ([...settings.stockeventsCashMappings] as DecodedCashMappingRow[])
          : next.stockeventsCashMappings,
      }
      const { settings: current, twrLiquidityAccounts, stockeventsCashMappings } = next
      if (
        !sameContent(merged, { settings: current, twrLiquidityAccounts, stockeventsCashMappings })
      )
        next = { ...next, ...merged }
      continue
    }
    if (!(change.entityType in READ_MODEL_COLLECTIONS)) {
      throw new Error('El cambio remoto requiere volver a cargar los datos.')
    }
    const entityType = change.entityType as ReadModelEntityType
    const key = READ_MODEL_COLLECTIONS[entityType]
    type ModelRow = { id: string; version?: number }
    const rows = ((next[key] ?? []) as ModelRow[]).slice()
    const index = rows.findIndex((row) => row.id === change.entityId)
    if (change.changeType === 'remove') {
      if (index < 0) continue
      rows.splice(index, 1)
    } else {
      const row = parseEntityPayload(change, entityType) as ModelRow
      if (index < 0) rows.push(row)
      else if ((row.version ?? 0) < (rows[index].version ?? 0)) continue
      else {
        // A same-version redelivery may be partial (an older producer that
        // omits fields it does not know, #307): keep what the previous row
        // had where the new one says nothing. A newer version replaces.
        const previous = rows[index]
        const merged =
          (row.version ?? 0) === (previous.version ?? 0) ? { ...previous, ...row } : row
        if (sameContent(merged, previous)) continue
        rows[index] = merged
      }
    }
    next = { ...next, [key]: rows } as SyncBootstrap
  }
  return { ...next, revision }
}

/**
 * Command fields arrive named as the command carries them (`isActive`,
 * `name` on a rule, `recurringRuleId`…); the read model holds the decoded
 * names. This is the one translation the pending overlay needs — everything
 * else merges field by field. `null` on an operation field deletes it,
 * which is how the row's `null` reads as absent in the `State`.
 */
const COMMAND_FIELD_RENAMES: Partial<Record<SyncEntityType, Record<string, string>>> = {
  subscription: { isActive: 'active' },
  recurringRule: { name: 'description', nextRunDate: 'nextOccurrenceDate' },
  pendingMovement: { recurringRuleId: 'ruleId', dueDate: 'occurrenceDate' },
}

/** Server-only command fields the decoded entity does not carry. */
const COMMAND_FIELDS_DROPPED: Partial<Record<SyncEntityType, string[]>> = {
  account: ['currency'],
  subscription: ['currency'],
  recurringRule: ['currency'],
  pendingMovement: ['currency'],
  budgetEntry: ['currency'],
  goal: ['currency'],
  contribution: ['currency'],
  wealthSnapshot: ['snapshotDate'],
  stockeventsCashEntry: ['currency'],
}

const OPERATION_FIELDS = ['instrumentId', 'side', 'units', 'unitPrice', 'fee', 'time']

function translateCommandFields(
  entityType: SyncEntityType,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const renames = COMMAND_FIELD_RENAMES[entityType] ?? {}
  const dropped = new Set(COMMAND_FIELDS_DROPPED[entityType] ?? [])
  const translated: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(data)) {
    if (value === undefined || dropped.has(field)) continue
    if (field === 'operation') {
      // The nested operation a movement command carries (ADR 0002) travels
      // through the same generic translation as every other field: `null`
      // clears the flattened fields, an object replaces them through the
      // Operation module (#623), an invalid one leaves the row as it was,
      // and an absent key (not this field) preserves them.
      if (value === null) {
        for (const flatField of OPERATION_FLAT_FIELDS) translated[flatField] = undefined
      } else if (typeof value === 'object') {
        const operation = transactionOperationSchema.safeParse(value)
        if (operation.success && operation.data) {
          const flat = flattenOperation(operation.data)
          for (const flatField of OPERATION_FLAT_FIELDS) translated[flatField] = flat[flatField]
        }
      }
      continue
    }
    if (entityType === 'account' && (field === 'isArchived' || field === 'isManualClose')) {
      translated[field === 'isArchived' ? 'archived' : 'manualClose'] =
        value === true ? true : undefined
      continue
    }
    if (entityType === 'recurringRule' && field === 'status') {
      translated.active = value === 'active'
      continue
    }
    const target = renames[field] ?? field
    if (
      value === null &&
      (entityType === 'recurringRule' || entityType === 'pendingMovement') &&
      OPERATION_FIELDS.includes(field)
    ) {
      translated[target] = undefined
      continue
    }
    translated[target] = value
  }
  return translated
}

function mergeTranslated(
  previous: Record<string, unknown>,
  translated: Record<string, unknown>,
): Record<string, unknown> {
  const next = { ...previous }
  for (const [field, value] of Object.entries(translated)) {
    if (value === undefined) delete next[field]
    else next[field] = value
  }
  return next
}

function overlayEntity(
  entityType: SyncEntityType,
  previous: Record<string, unknown>,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const { balanceChanges, ...fields } = data
  const next = mergeTranslated(previous, translateCommandFields(entityType, fields))
  if (balanceChanges) {
    next.balances = applyBalanceChanges(
      (next.balances ?? []) as BalanceChange[],
      balanceChanges as BalanceChange[],
    )
  }
  if (entityType === 'pendingMovement') {
    const ruleId = next.ruleId
    const occurrenceDate = next.occurrenceDate
    if (typeof ruleId === 'string' && typeof occurrenceDate === 'string') {
      next.occurrenceKey = `${ruleId}:${occurrenceDate}`
    }
  }
  return next
}

/**
 * Whether a server row still holds, in the fields an edit changes, what the person had on screen
 * when making it (`OutboxEntry.seen`): then the edit replaces nothing of what another device did.
 */
export function stillHolds(
  entityType: SyncEntityType,
  row: unknown,
  seen: Record<string, unknown>,
): boolean {
  const decoded = entityRowValidators[entityType].safeParse(row)
  if (!decoded.success) return false
  const held = decoded.data as Record<string, unknown>
  const { balanceChanges, ...fields } = seen
  const balances = (held.balances ?? []) as BalanceChange[]
  return (
    Object.entries(translateCommandFields(entityType, fields)).every(([field, value]) =>
      sameContent(held[field] ?? null, value ?? null),
    ) &&
    ((balanceChanges ?? []) as BalanceChange[]).every(
      ({ accountId, balance }) =>
        (balances.find((item) => item.accountId === accountId)?.balance ?? null) === balance,
    )
  )
}

/** What the settings named in `patch` hold in `model`, to compare it with what another device left. */
export function heldSettings(
  model: SyncBootstrap,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const settings = (model.settings ?? {}) as Record<string, unknown>
  return Object.fromEntries(
    Object.keys(patch).map((key) => {
      // The two lists the model keeps in rows of their own, in no particular order.
      if (key === 'twrLiquidityAccountIds') {
        return [
          key,
          (model.twrLiquidityAccounts ?? []).map(({ accountId }) => accountId).toSorted(),
        ]
      }
      if (key === 'stockeventsCashMappings') {
        const mappings =
          model.settings?.stockeventsCashMappings ?? model.stockeventsCashMappings ?? []
        return [
          key,
          mappings.map(({ accountId, watchlistId }) => [watchlistId, accountId ?? null]).toSorted(),
        ]
      }
      return [key, settings[key] ?? null]
    }),
  )
}

/** Whether the server's settings still hold what the person saw when changing them (`seen`). */
export const settingsStillHold = (model: SyncBootstrap, seen: Record<string, unknown>): boolean =>
  sameContent(heldSettings(model, seen), seen)

/**
 * Shows an occurrence confirmed with its movement. One that is not open any more stays as the
 * server holds it, without a second movement: the server will not write this one either.
 */
function overlayConfirmation(
  model: SyncBootstrap,
  command: Extract<SyncCommandInput, { action: 'confirmOccurrence' }>,
): void {
  const key = `${command.recurringRuleId}:${command.dueDate}`
  const occurrence =
    model.pendingMovements.find((row) => row.id === command.occurrenceId) ??
    model.pendingMovements.find((row) => row.occurrenceKey === key)
  if (occurrence?.status !== 'pending') return
  const transactionId = String(command.transaction.id)
  const confirmed = overlayEntity('pendingMovement', occurrence as Record<string, unknown>, {
    ...command.occurrence,
    status: 'confirmed',
    transactionId,
  })
  model.pendingMovements = model.pendingMovements.map((row) =>
    row === occurrence ? (confirmed as typeof row) : row,
  )
  if (model.transactions.some((row) => row.id === transactionId)) return
  const movement = overlayEntity('transaction', { id: transactionId }, command.transaction)
  model.transactions = [...model.transactions, movement as (typeof model.transactions)[number]]
}

/**
 * Returns a copy of `model` with every pending command applied in queue
 * order. Never mutates its arguments; unknown command shapes are skipped.
 */
export function applyPendingCommands(
  model: SyncBootstrap,
  commands: SyncCommandInput[],
): SyncBootstrap {
  const next: SyncBootstrap = { ...model }

  for (const command of commands) {
    if (command.action === 'settingsUpdate') {
      const patch = command.patch as Record<string, unknown>
      const settings: DecodedSettings = { ...((next.settings as DecodedSettings | null) ?? {}) }
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue
        // The one setting the model keeps in rows of its own.
        if (key === 'twrLiquidityAccountIds') {
          next.twrLiquidityAccounts = (value as string[]).map((accountId) => ({ accountId }))
          continue
        }
        ;(settings as Record<string, unknown>)[key] = value
      }
      next.settings = settings
      continue
    }
    if (command.action === 'confirmOccurrence') {
      overlayConfirmation(next, command)
      continue
    }
    if (!('entityType' in command)) {
      continue
    }
    const collection = SYNC_COLLECTIONS[command.entityType as SyncEntityType]
    if (!collection) {
      continue
    }
    let rows = ((next[collection] as { id: string }[] | undefined) ?? []).slice()

    if (command.action === 'create') {
      const data = command.data as Record<string, unknown>
      // An entity created from now on carries its own identity (ADR 0001),
      // so the queued row is addressed by `data.id` — the same id the server
      // will store it under.
      const id = String(data.id ?? '')
      // A create whose row already arrived from the server is not re-added:
      // the server's version is the better one.
      if (!id || !rows.some((row) => row.id === id)) {
        const overlaid = overlayEntity(command.entityType, { id }, data)
        // A duplicate occurrence create (#658): the server already holds the
        // canonical occurrence for the same rule+dueDate, so the optimistic
        // ghost must not overlay a second row over it.
        const optimisticKey =
          command.entityType === 'pendingMovement'
            ? (overlaid as { occurrenceKey?: unknown }).occurrenceKey
            : undefined
        const hasCanonicalOccurrence =
          typeof optimisticKey === 'string' &&
          rows.some((row) => (row as { occurrenceKey?: unknown }).occurrenceKey === optimisticKey)
        // Same for a subscription charge that another tab or device already made.
        const charge = overlaid as { subscriptionId?: unknown; subscriptionChargeDate?: unknown }
        const hasCanonicalCharge =
          command.entityType === 'transaction' &&
          Boolean(charge.subscriptionId) &&
          (rows as (typeof charge)[]).some(
            (row) =>
              row.subscriptionId === charge.subscriptionId &&
              row.subscriptionChargeDate === charge.subscriptionChargeDate,
          )
        // The server will apply it to the row it holds for the same key: shown instead of it,
        // so there is one row and a later edit still goes through this create.
        const key = NATURAL_KEYS[command.entityType]
        if (key?.every((field) => (overlaid[field] ?? null) !== null)) {
          rows = rows.filter((row) =>
            key.some((field) => (row as Record<string, unknown>)[field] !== overlaid[field]),
          )
        }
        if (!hasCanonicalOccurrence && !hasCanonicalCharge) {
          rows.push(overlaid as (typeof rows)[number])
        }
      }
    } else if (command.action === 'update') {
      const index = rows.findIndex((row) => row.id === String(command.entityId))
      if (index >= 0) {
        rows[index] = overlayEntity(
          command.entityType,
          rows[index] as Record<string, unknown>,
          command.patch as Record<string, unknown>,
        ) as (typeof rows)[number]
      }
    } else if (command.action === 'remove') {
      const index = rows.findIndex((row) => row.id === String(command.entityId))
      if (index >= 0) {
        rows.splice(index, 1)
      }
    } else {
      continue
    }

    ;(next as unknown as Record<string, unknown>)[collection] = rows
  }

  return next
}
