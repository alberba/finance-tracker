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
  SYNC_COLLECTIONS as REGISTRY_COLLECTIONS,
  SYNC_ENTITY_TYPES,
  entityDecodedValidators,
  entityRowValidators,
  settingsDecodedValidator,
  settingsRowValidator,
  transactionOperationSchema,
  type DecodedSettings,
  type DecodedSyncEntity,
  type DecodedTransaction,
  type SyncCommandInput,
  type SyncEntityType,
} from '../server/sync/command-schemas'
import type { SyncBootstrap } from './state-projection'

/** Collection per entity, from the shared entity registry (#619) — never a parallel list. */
export const SYNC_COLLECTIONS = REGISTRY_COLLECTIONS satisfies Record<
  SyncEntityType,
  keyof SyncBootstrap
>

/**
 * Version of the decoded read-model shape the cache stores (#620). A cache
 * written by another shape version is discarded whole (bootstrap and
 * per-entity stores, never the outbox) and the next sync is a full one.
 */
export const READ_MODEL_SHAPE_VERSION = 1

export interface RemoteChange {
  revision?: number
  entityType: string
  entityId: string
  changeType: string
  payload: string | null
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
const catalogQuote = Schema.Struct({
  id: Schema.optional(Schema.String),
  price: Schema.Finite,
  currency: nonEmptyString,
  quotedAt: nonEmptyString,
  previousClose: Schema.optional(Schema.NullOr(Schema.Finite)),
  changePercent: Schema.optional(Schema.NullOr(Schema.Finite)),
})
const catalogInstrument = Schema.Struct({
  id: nonEmptyString,
  symbol: nonEmptyString,
  normalizedSymbol: Schema.optional(Schema.NullOr(Schema.String)),
  assetClass: Schema.optional(Schema.NullOr(Schema.String)),
  currency: nonEmptyString,
  // #622: the price source is optional — no source, no quote to fetch.
  provider: Schema.optional(Schema.NullOr(Schema.String)),
  quoteSymbol: Schema.optional(Schema.NullOr(Schema.String)),
  market: Schema.optional(Schema.NullOr(Schema.String)),
  userInstrument: Schema.Struct({
    id: nonEmptyString,
    alias: Schema.optional(Schema.NullOr(Schema.String)),
    instrumentId: Schema.optional(Schema.String),
  }),
  quotes: Schema.optional(Schema.Array(catalogQuote)),
})
const catalogInstrumentValidator = validator(catalogInstrument, {
  onExcessProperty: 'ignore',
})

/** Bootstrap-only extras that are not sync entities (catalog instruments live here, #622). */
export type DecodedCashMappingRow = Schema.Schema.Type<typeof cashMappingRow>
export type DecodedCatalogQuote = Schema.Schema.Type<typeof catalogQuote>
export type DecodedCatalogInstrument = Schema.Schema.Type<typeof catalogInstrument>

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
/** Top-level wire shape only; every row is then decoded by its entity schema. */
const bootstrapShape = validator(
  Schema.Struct({
    revision: nonNegativeInt,
    settings: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    ...Object.fromEntries(
      Object.values(SYNC_COLLECTIONS).map((collection) => [
        collection,
        Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      ]),
    ),
    instruments: Schema.optional(Schema.Array(Schema.Record(Schema.String, Schema.Unknown))),
    twrLiquidityAccounts: Schema.optional(
      Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    ),
    stockeventsCashMappings: Schema.optional(
      Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    ),
  }),
  { onExcessProperty: 'ignore' },
)

function decodeRows<T extends SyncEntityType>(
  entityType: T,
  rows: unknown[],
  validators: typeof entityRowValidators | typeof entityDecodedValidators,
): DecodedSyncEntity<T>[] {
  return rows.map((row) => {
    const parsed = validators[entityType].safeParse(row)
    if (!parsed.success) throw new Error('invalid row')
    return parsed.data as DecodedSyncEntity<T>
  })
}

function decodeCashMappings(rows: unknown[]): DecodedCashMappingRow[] {
  return rows.map((row) => {
    const parsed = cashMappingValidator.safeParse(row)
    if (!parsed.success) throw new Error('invalid row')
    return { accountId: parsed.data.accountId ?? null, watchlistId: parsed.data.watchlistId }
  })
}

function decodeCatalog(rows: unknown[]): DecodedCatalogInstrument[] {
  return rows.map((row) => {
    const parsed = catalogInstrumentValidator.safeParse(row)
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
      SYNC_ENTITY_TYPES.map((entityType) => {
        const collection = SYNC_COLLECTIONS[entityType]
        const validators = fromCache ? entityDecodedValidators : entityRowValidators
        return [collection, decodeRows(entityType, wire[collection] as unknown[], validators)]
      }),
    )
    const model = {
      revision: wire.revision as number,
      settings,
      ...collections,
    } as SyncBootstrap
    if (wire.instruments !== undefined) {
      model.instruments = decodeCatalog(wire.instruments as unknown[])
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

/** Decodes one confirmed server entity for the per-entity cache stores; `null` when it does not decode. */
export function decodeConfirmedEntity(
  entityType: SyncEntityType,
  input: unknown,
): { id: string; [key: string]: unknown } | null {
  const parsed = entityRowValidators[entityType].safeParse(input)
  if (!parsed.success) return null
  return parsed.data as { id: string; [key: string]: unknown }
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

function parseEntityPayload<T extends SyncEntityType>(
  change: RemoteChange,
  entityType: T,
): DecodedSyncEntity<T> {
  const parsed = parseJsonPayload(change.payload, 'Entidad remota inválida.')
  const decoded = entityRowValidators[entityType].safeParse(parsed)
  if (!decoded.success) throw new Error('Entidad remota inválida.')
  if (decoded.data.id !== change.entityId) throw new Error('Entidad remota inválida.')
  return decoded.data
}

export function emptyReadModel(): SyncBootstrap {
  const collections = Object.fromEntries(
    Object.values(SYNC_COLLECTIONS).map((collection) => [collection, []]),
  )
  return { revision: 0, settings: null, ...collections } as SyncBootstrap
}

/** Advances the projection only after every change can be represented. */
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
      next = {
        ...next,
        settings: { ...next.settings, ...settings },
        twrLiquidityAccounts: settings.twrLiquidityAccounts
          ? [...settings.twrLiquidityAccounts]
          : next.twrLiquidityAccounts,
        stockeventsCashMappings: settings.stockeventsCashMappings
          ? ([...settings.stockeventsCashMappings] as DecodedCashMappingRow[])
          : next.stockeventsCashMappings,
      }
      continue
    }
    if (!(change.entityType in SYNC_COLLECTIONS)) {
      throw new Error('El cambio remoto requiere volver a cargar los datos.')
    }
    const entityType = change.entityType as SyncEntityType
    const key = SYNC_COLLECTIONS[entityType]
    const rows = ((next[key] ?? []) as DecodedSyncEntity<SyncEntityType>[]).slice()
    const index = rows.findIndex((row) => row.id === change.entityId)
    if (change.changeType === 'remove') {
      if (index >= 0) rows.splice(index, 1)
    } else {
      const row = parseEntityPayload(change, entityType) as DecodedSyncEntity<SyncEntityType>
      if (index < 0) rows.push(row)
      else if ((row.version ?? 0) >= (rows[index].version ?? 0)) {
        const previous = rows[index]
        const decodedRow = row as DecodedTransaction
        const decodedPrevious = previous as DecodedTransaction
        const sameVersionInvestmentWithoutOperation =
          entityType === 'transaction' &&
          decodedRow.type === 'investment' &&
          decodedPrevious.type === 'investment' &&
          (row.version ?? 0) === (previous.version ?? 0) &&
          !decodedRow.tradeDetail &&
          decodedPrevious.tradeDetail
        const merged = sameVersionInvestmentWithoutOperation
          ? { ...decodedRow, tradeDetail: decodedPrevious.tradeDetail }
          : row
        rows[index] = merged as DecodedSyncEntity<SyncEntityType>
      }
    }
    next = { ...next, [key]: rows }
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

const OPERATION_FIELDS = ['symbol', 'side', 'units', 'unitPrice', 'fee', 'time']

function translateCommandFields(
  entityType: SyncEntityType,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const renames = COMMAND_FIELD_RENAMES[entityType] ?? {}
  const dropped = new Set(COMMAND_FIELDS_DROPPED[entityType] ?? [])
  const translated: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(data)) {
    if (value === undefined || dropped.has(field)) continue
    if (field === 'operation') continue
    if (entityType === 'account' && field === 'isArchived') {
      translated.archived = value === true ? true : undefined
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

/** A queued operation uses the command shape; the read model expects a trade detail. */
function overlayEntity(
  entityType: SyncEntityType,
  previous: Record<string, unknown>,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const next = mergeTranslated(previous, translateCommandFields(entityType, data))
  if (entityType === 'pendingMovement') {
    const ruleId = next.ruleId
    const occurrenceDate = next.occurrenceDate
    if (typeof ruleId === 'string' && typeof occurrenceDate === 'string') {
      next.occurrenceKey = `${ruleId}:${occurrenceDate}`
    }
  }
  if (entityType !== 'transaction') return next
  if (next.type !== 'investment' || data.operation === null) {
    delete next.tradeDetail
    return next
  }
  const operation = transactionOperationSchema.safeParse(data.operation)
  if (operation.success && operation.data) {
    next.tradeDetail = {
      instrumentId: operation.data.instrumentId ?? null,
      side: operation.data.side,
      quantity: operation.data.units,
      price: operation.data.unitPrice,
      fee: operation.data.fee,
      currency: typeof next.currency === 'string' ? next.currency : '',
    }
  }
  return next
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
        ;(settings as Record<string, unknown>)[key] = value
      }
      next.settings = settings
      continue
    }
    if (!('entityType' in command)) {
      continue
    }
    const collection = SYNC_COLLECTIONS[command.entityType as SyncEntityType]
    if (!collection) {
      continue
    }
    const rows = ((next[collection] as { id: string }[] | undefined) ?? []).slice()

    if (command.action === 'create') {
      const data = command.data as Record<string, unknown>
      // An entity created from now on carries its own identity (ADR 0001),
      // so the queued row is addressed by `data.id` — the same id the server
      // will store it under.
      const id = String(data.id ?? '')
      // A create whose row already arrived from the server is not re-added:
      // the server's version is the better one.
      if (!id || !rows.some((row) => row.id === id)) {
        rows.push(overlayEntity(command.entityType, { id }, data) as (typeof rows)[number])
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
