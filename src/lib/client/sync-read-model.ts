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
 * Both operations address entities through the single `SYNC_COLLECTIONS`
 * map. This module is the seam a second adapter (the demo, #606) plugs into:
 * it supplies a model and a queue, and these operations do the rest.
 */

import { Schema } from 'effect'

import { validator } from '../schema'
import {
  transactionOperationSchema,
  type SyncCommandInput,
  type SyncEntityType,
} from '../server/sync/command-schemas'
import type { CachedEntity } from './idb-cache'
import type { SyncV2Bootstrap } from './v2-state-projection'

export const SYNC_COLLECTIONS = {
  account: 'accounts',
  category: 'categories',
  transaction: 'transactions',
  subscription: 'subscriptions',
  recurringRule: 'recurringRules',
  pendingMovement: 'pendingMovements',
  budgetEntry: 'budgetEntries',
  goal: 'goals',
  contribution: 'contributions',
  userInstrument: 'userInstruments',
  wealthSnapshot: 'wealthSnapshots',
  stockeventsMapping: 'stockeventsSymbolMappings',
  stockeventsCashEntry: 'stockeventsCashSyncEntries',
} as const satisfies Record<SyncEntityType, keyof SyncV2Bootstrap>

export interface RemoteChange {
  revision?: number
  entityType: string
  entityId: string
  changeType: string
  payload: string | null
}

/**
 * Wire shapes as they enter this module. Network data is validated here,
 * once, with Effect Schema — never again downstream. Excess properties are
 * ignored because server rows carry storage columns (`id`, `userId`,
 * `createdAt` on a change; `year` on a bootstrap) that are not part of the
 * read model. Entity rows keep every field: the schema only gates their
 * shape, so the parsed original is what gets applied.
 */
const nonEmptyString = Schema.String.check(Schema.isMinLength(1))
const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const cachedEntityShape = validator(Schema.Struct({ id: nonEmptyString }), {
  onExcessProperty: 'ignore',
})
const recordShape = validator(Schema.Record(Schema.String, Schema.Unknown), {
  onExcessProperty: 'ignore',
})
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
const entityListShape = Schema.Array(cachedEntityShape.schema)
const recordListShape = Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
const syncBootstrapShape = validator(
  Schema.Struct({
    revision: nonNegativeInt,
    settings: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    accounts: entityListShape,
    categories: entityListShape,
    transactions: entityListShape,
    subscriptions: entityListShape,
    recurringRules: entityListShape,
    pendingMovements: entityListShape,
    budgetEntries: entityListShape,
    goals: entityListShape,
    contributions: entityListShape,
    userInstruments: entityListShape,
    wealthSnapshots: entityListShape,
    instruments: Schema.optional(recordListShape),
    twrLiquidityAccounts: Schema.optional(recordListShape),
    stockeventsSymbolMappings: Schema.optional(recordListShape),
    stockeventsCashMappings: Schema.optional(recordListShape),
    stockeventsCashSyncEntries: Schema.optional(recordListShape),
  }),
  { onExcessProperty: 'ignore' },
)

/** Validates a bootstrap payload as it enters the read model; throws when it is not one. */
export function parseSyncBootstrap(input: unknown): SyncV2Bootstrap {
  if (!syncBootstrapShape.safeParse(input).success) {
    throw new Error('El bootstrap recibido no es válido.')
  }
  return input as SyncV2Bootstrap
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

function parseEntityPayload(change: RemoteChange): CachedEntity {
  const parsed = parseJsonPayload(change.payload, 'Entidad remota inválida.')
  if (!cachedEntityShape.safeParse(parsed).success) {
    throw new Error('Entidad remota inválida.')
  }
  const row = parsed as CachedEntity
  if (row.id !== change.entityId) throw new Error('Entidad remota inválida.')
  return row
}

export function emptyReadModel(): SyncV2Bootstrap {
  return {
    revision: 0,
    settings: null,
    accounts: [],
    categories: [],
    transactions: [],
    subscriptions: [],
    recurringRules: [],
    pendingMovements: [],
    budgetEntries: [],
    goals: [],
    contributions: [],
    userInstruments: [],
    wealthSnapshots: [],
  }
}

/** Advances the projection only after every change can be represented. */
export function applyRemoteChanges(
  model: SyncV2Bootstrap,
  changes: RemoteChange[],
  revision: number,
): SyncV2Bootstrap {
  const validated = changes.map(parseRemoteChange)
  let next = { ...model }
  for (const change of validated) {
    if (change.entityType === 'userSettings') {
      const parsed = parseJsonPayload(change.payload, 'Ajustes remotos inválidos.')
      if (!recordShape.safeParse(parsed).success || Array.isArray(parsed)) {
        throw new Error('Ajustes remotos inválidos.')
      }
      const settings = parsed as {
        version?: unknown
        twrLiquidityAccounts?: CachedEntity[]
        stockeventsCashMappings?: CachedEntity[]
      } & Record<string, unknown>
      if (Number(settings.version ?? 0) < Number(next.settings?.version ?? 0)) continue
      next = {
        ...next,
        settings: { ...next.settings, ...settings },
        twrLiquidityAccounts: settings.twrLiquidityAccounts ?? next.twrLiquidityAccounts,
        stockeventsCashMappings: settings.stockeventsCashMappings ?? next.stockeventsCashMappings,
      }
      continue
    }
    if (!(change.entityType in SYNC_COLLECTIONS)) {
      throw new Error('El cambio remoto requiere volver a cargar los datos.')
    }
    const key = SYNC_COLLECTIONS[change.entityType as SyncEntityType]
    const rows: CachedEntity[] = (next[key] ?? []).slice()
    const index = rows.findIndex((row) => row.id === change.entityId)
    if (change.changeType === 'remove') {
      if (index >= 0) rows.splice(index, 1)
    } else {
      const row = parseEntityPayload(change)
      if (index < 0) rows.push(row)
      else if (Number(row.version ?? 0) >= Number(rows[index].version ?? 0)) {
        const previous = rows[index]
        const sameVersionInvestmentWithoutOperation =
          change.entityType === 'transaction' &&
          row.type === 'investment' &&
          previous.type === 'investment' &&
          Number(row.version ?? 0) === Number(previous.version ?? 0) &&
          !('tradeDetail' in row) &&
          previous.tradeDetail
        rows[index] = sameVersionInvestmentWithoutOperation
          ? { ...row, tradeDetail: previous.tradeDetail }
          : row
      }
    }
    next = { ...next, [key]: rows }
  }
  return { ...next, revision }
}

function matches(entity: CachedEntity, reference: string): boolean {
  return entity.id === reference || entity.legacyId === reference
}

/** A queued operation uses the command shape; the read model expects a trade detail. */
function overlayEntity(
  entityType: SyncEntityType,
  previous: CachedEntity,
  data: Record<string, unknown>,
): CachedEntity {
  const next = { ...previous, ...data }
  if (entityType !== 'transaction') return next
  if (next.type !== 'investment' || data.operation === null) {
    next.tradeDetail = null
    return next
  }
  const operation = transactionOperationSchema.safeParse(data.operation)
  if (operation.success && operation.data) {
    next.tradeDetail = {
      symbol: operation.data.symbol ?? null,
      instrumentId: operation.data.instrumentId ?? null,
      side: operation.data.side,
      quantity: String(operation.data.units),
      price: operation.data.unitPrice,
      fee: operation.data.fee,
      currency: next.currency,
    }
  }
  return next
}

/**
 * Returns a copy of `model` with every pending command applied in queue
 * order. Never mutates its arguments; unknown command shapes are skipped.
 */
export function applyPendingCommands(
  model: SyncV2Bootstrap,
  commands: SyncCommandInput[],
): SyncV2Bootstrap {
  const next: SyncV2Bootstrap = { ...model }

  for (const command of commands) {
    if (command.action === 'settingsUpdate') {
      const patch = command.patch as Record<string, unknown>
      const settings = { ...((next.settings as Record<string, unknown> | null) ?? {}) }
      for (const [key, value] of Object.entries(patch)) {
        if (
          key === 'onboardingPresented' ||
          key === 'onboardingDismissed' ||
          key === 'onboardingCompleted' ||
          key === 'tourDesktopSeen' ||
          key === 'tourMobileSeen' ||
          key === 'stockeventsEnabled' ||
          key === 'stockeventsTradesToCash'
        ) {
          settings[key] = value === true ? 1 : 0
        } else if (key === 'stockeventsCashMappings') {
          settings['stockeventsCashMappings'] = value
        } else if (key === 'twrLiquidityAccountIds') {
          settings['twrLiquidityAccountIds'] = value
        } else {
          settings[key] = value
        }
      }
      next.settings = settings as SyncV2Bootstrap['settings']
      continue
    }
    if (!('entityType' in command)) {
      continue
    }
    const collection = SYNC_COLLECTIONS[command.entityType as SyncEntityType]
    if (!collection) {
      continue
    }
    const rows = ((next[collection] as CachedEntity[] | undefined) ?? []).slice()

    if (command.action === 'create') {
      const data = command.data as Record<string, unknown>
      // An entity created from now on carries its own identity (ADR 0001),
      // so the queued row is addressed by `data.id` — the same id the server
      // will store it under.
      const id = String(data.id ?? '')
      // A create whose row already arrived from the server is not re-added:
      // the server's version is the better one.
      if (!id || !rows.some((row) => matches(row, id))) {
        rows.push(overlayEntity(command.entityType, { id }, data))
      }
    } else if (command.action === 'update') {
      const index = rows.findIndex((row) => matches(row, String(command.entityId)))
      if (index >= 0) {
        rows[index] = overlayEntity(
          command.entityType,
          rows[index],
          command.patch as Record<string, unknown>,
        )
      }
    } else if (command.action === 'remove') {
      const index = rows.findIndex((row) => matches(row, String(command.entityId)))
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
