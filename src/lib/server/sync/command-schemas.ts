/**
 * Effect Schema schemas for `POST /api/sync` command payloads.
 *
 * A sync command is one of five discriminated shapes (on the `action`
 * field): `create`, `update`, `remove` (each scoped to one of the
 * `SYNC_ENTITY_TYPES` aggregates below), `settingsUpdate` (the `user_settings`
 * singleton, which has no `entityId` to address and so carries an optional
 * `baseVersion` as its only optimistic-concurrency guard), and `noop`
 * (a no-op command — useful for idempotency-replay tests without mutating
 * anything). `commandId` is the client-supplied id that becomes
 * `sync_commands.id`'s primary key, enforcing idempotent replay.
 *
 * This module used to import zod. It is shared by the client outbox and the
 * server endpoints, so moving it to Effect Schema is what takes zod out of the
 * client bundle (ADR-0006, fase 7). Objects reject excess properties through
 * `safeParse` in `src/lib/schema.ts`, the behaviour the `.strict()` zod
 * schemas provided.
 *
 * Deliberately out of scope:
 * `investment_trade_details` (a sub-entity of an aggregate root, not addressed
 * directly by a sync command here). Sub-entities the user edits travel nested
 * instead, the same way an investment operation travels nested inside its
 * transaction (ADR 0002) — never as their own sync command:
 * `snapshot_balances` inside `wealthSnapshot.balances`,
 * `contribution_allocations` inside `contribution.allocations`, and
 * `twr_liquidity_accounts` as the whole selection in
 * `settingsUpdate.patch.twrLiquidityAccountIds`.
 * `integration_credentials` and the
 * global `market_instruments` catalog (not per-user data; the per-user
 * tracking link is the `userInstrument` entity). `stockevents_symbol_mappings` carries its own `version`
 * column, so it syncs as the `stockeventsMapping` entity; the Stock Events
 * `enabled` flag and cash mappings travel inside `settingsUpdate`.
 */

import { Schema, SchemaGetter } from 'effect'
import { flattenOperation } from '../../operation'
import { dashboardLayoutSchema } from '../../dashboard-layout'
import { investmentGroupingSchema } from '../../investment-grouping'

import { validator, type Validator } from '../../schema'
import { TRANSACTION_TYPES } from '../../../scripts/types'
import {
  INTEGRATION_SYNC_STATUSES,
  MOVEMENT_LINK_ROLES,
  PROVIDER_OPERATION_COMPATIBILITIES,
} from '../../integration-types'

const nullableString = Schema.NullOr(Schema.String)
const nonEmpty = Schema.String.check(Schema.isMinLength(1))
const optionalText = Schema.optional(nullableString)
const optionalBoolean = Schema.optional(Schema.Boolean)
const finite = Schema.Finite
const nullableFinite = Schema.NullOr(finite)
const isoDate = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))
const int = Schema.Int
const intInRange = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(minimum), Schema.isLessThanOrEqualTo(maximum))
const nonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

// Shared by the commands and the rows: a value the command let through and the row
// did not would leave the user's whole bootstrap unreadable on every device.
// The movement types are declared once (#629): a new one reaches both.
const transactionType = Schema.Literals(TRANSACTION_TYPES)
const accountKind = Schema.Literals(['cash', 'investment', 'liability'])
const investmentSide = Schema.Literals(['buy', 'sell', 'opening'])

/**
 * A catalog instrument definition (#622): creating a tracking link with a
 * typed symbol finds-or-creates the shared catalog row by (symbol, market);
 * editing a link patches these fields on the catalog row (the price source
 * lives there, once). No per-user copy survives.
 */
const instrumentType = Schema.Literals(['stock', 'etf', 'fund', 'crypto'])

const instrumentCatalogFields = {
  symbol: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100))),
  market: Schema.optional(Schema.String.check(Schema.isMaxLength(100))),
  type: Schema.optional(instrumentType),
  currency: Schema.optional(Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/))),
  provider: Schema.optional(nullableString),
  quoteSymbol: Schema.optional(nullableString),
}

/**
 * Outcome of one command in `POST /api/sync`'s `results`, shared with the
 * client outbox (`src/stores/sync.ts`).
 *
 * `rejected` is terminal: the command can never succeed as sent (invalid
 * payload, dangling reference, entity in use), so the client drops it
 * instead of blocking the FIFO outbox behind it (audit §2.1/§2.3).
 *
 * `in_progress` is transient: another request still holds the command's
 * reservation (a retry or second tab racing the first send). Nothing is
 * stored; the batch halts and the client resends later.
 */
export type CommandStatus =
  'applied' | 'conflict' | 'not_found' | 'noop' | 'rejected' | 'in_progress'

/**
 * Canonical occurrence/Movement resolution carried by command outcomes
 * (#657): a duplicate occurrence create, an idempotent confirmation or a
 * blocked relink returns the ids the server actually holds so the client can
 * adopt them (#658). `transactionId` is `null` while the occurrence is open.
 */
export interface CommandResolution {
  occurrenceId: string
  transactionId: string | null
}

/** Statuses after which `applySyncBatch` stops: later commands must wait (FIFO). */
export function haltsBatch(status: CommandStatus): boolean {
  return status === 'conflict' || status === 'in_progress'
}

export const SYNC_ENTITY_TYPES = [
  'account',
  'category',
  // Before `transaction`: a backup is restored in this order and a charge names its subscription.
  'subscription',
  // Before `transaction` too: restoring a purchase tracks its instrument, which would take a new id.
  'userInstrument',
  'transaction',
  'recurringRule',
  'pendingMovement',
  'budgetEntry',
  'goal',
  'contribution',
  'wealthSnapshot',
  'stockeventsMapping',
  'stockeventsCashEntry',
] as const

export type SyncEntityType = (typeof SYNC_ENTITY_TYPES)[number]

/**
 * The bootstrap/read-model collection each entity lives in (#619). This map —
 * with the command schemas below — is the shared half of the entity registry
 * (`entity-registry.ts` binds each entry to its table and repository on the
 * server); the client read model (`SYNC_COLLECTIONS` in
 * `src/lib/client/sync-read-model.ts`) re-exports it so no module keeps a
 * parallel list of collections.
 */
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
} as const satisfies Record<SyncEntityType, string>

/**
 * Entities that are the same one when these fields match, whatever their id: creating one that
 * already exists is applied to the stored row, whose id the client adopts.
 */
export const NATURAL_KEYS: Partial<Record<SyncEntityType, readonly string[]>> = {
  budgetEntry: ['categoryId', 'year', 'month'],
  wealthSnapshot: ['year', 'month'],
}

export type SyncCollectionName = (typeof SYNC_COLLECTIONS)[keyof typeof SYNC_COLLECTIONS]

/**
 * Server-owned integration entities exposed read-only through bootstrap,
 * changes, export/import and wipe (#659). They have no client command: the
 * command schemas above only accept `SYNC_ENTITY_TYPES`.
 */
export const READ_ONLY_ENTITY_TYPES = [
  'integrationConnection',
  'providerOperation',
  'movementLink',
] as const

export type ReadOnlyEntityType = (typeof READ_ONLY_ENTITY_TYPES)[number]

export const READ_ONLY_COLLECTIONS = {
  integrationConnection: 'integrationConnections',
  providerOperation: 'providerOperations',
  movementLink: 'movementLinks',
} as const satisfies Record<ReadOnlyEntityType, string>

/** Every read-model entity: client commands plus server-owned read-only rows. */
export const READ_MODEL_ENTITY_TYPES = [...SYNC_ENTITY_TYPES, ...READ_ONLY_ENTITY_TYPES] as const

export type ReadModelEntityType = (typeof READ_MODEL_ENTITY_TYPES)[number]

export const READ_MODEL_COLLECTIONS = {
  ...SYNC_COLLECTIONS,
  ...READ_ONLY_COLLECTIONS,
} as const satisfies Record<ReadModelEntityType, string>

export type ReadModelCollectionName = (typeof READ_MODEL_COLLECTIONS)[ReadModelEntityType]

const entityTypeSchema = Schema.Literals(SYNC_ENTITY_TYPES)

/** What an account held when it was closed (`CloseParts`). */
const nonNegative = finite.check(Schema.isGreaterThanOrEqualTo(0))
const partValue = Schema.NullOr(nonNegative)
const MAX_CLOSE_INSTRUMENTS = 1000
const closePartsValue = Schema.Struct({
  holdings: Schema.Record(Schema.String, partValue).check(
    Schema.isMaxProperties(MAX_CLOSE_INSTRUMENTS),
  ),
  other: Schema.optional(partValue),
  before: Schema.optional(
    Schema.Record(Schema.String, Schema.Struct({ units: nonNegative, cost: nonNegative })).check(
      Schema.isMaxProperties(MAX_CLOSE_INSTRUMENTS),
    ),
  ),
})
const closeParts = Schema.optional(Schema.NullOr(closePartsValue))
export const decodeCloseParts = Schema.decodeUnknownOption(closePartsValue)

/** One account's balance nested inside a `wealthSnapshot` command — see the module doc comment. */
const wealthSnapshotBalance = Schema.Struct({
  accountId: Schema.String.check(Schema.isMinLength(1)),
  balance: finite,
  currency: Schema.String.check(Schema.isMinLength(1)),
  parts: closeParts,
  /** Filled in by the app, not by the person: it never replaces a balance already stored. */
  onlyIfMissing: optionalBoolean,
})

/** A change to one account's balance: null takes it out, and the other accounts keep theirs. */
const wealthSnapshotBalanceChange = Schema.Struct({
  ...wealthSnapshotBalance.fields,
  balance: nullableFinite,
})

/** One account's share of a contribution's flow, nested inside a `contribution` command. */
const contributionAllocation = Schema.Struct({
  accountId: nullableString,
  amount: finite,
})

/**
 * The operation ("Operación", CONTEXT.md) that gives an investment movement
 * its content. A recurring rule and a pending movement are both a movement
 * template, so both carry it — and both leave it absent when they are not
 * investments.
 */
const operationFields = {
  // Catalog instrument id (#654): the template's operation references an
  // instrument, never a loose symbol. Required on investment templates by the
  // repository, absent on the rest.
  instrumentId: optionalText,
  side: Schema.optional(Schema.NullOr(investmentSide)),
  units: Schema.optional(nullableFinite),
  unitPrice: Schema.optional(nullableFinite),
  fee: Schema.optional(nullableFinite),
  time: optionalText,
}

/** The exchange of an operation in another currency (#694, `OperationExchange`). */
const operationExchange = Schema.Struct({
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  // Below this, nothing is left of it in the twelve decimals it is stored with.
  rate: finite.check(Schema.isGreaterThanOrEqualTo(5e-13)),
  shownIn: Schema.Literals(['base', 'operation']),
})
export const operationExchangeSchema = validator(operationExchange)

/**
 * The same operation, as it travels nested inside a movement's command. The
 * movement's own `time` lives beside it on the movement, not in here.
 */
export const transactionOperationSchema = validator(
  Schema.Struct({
    // Catalog instrument id (#622): the only reference, no loose symbol.
    instrumentId: nonEmpty,
    side: investmentSide,
    units: finite,
    unitPrice: finite,
    fee: finite,
    // Null: price and fee are in the movement's own currency. Absent on a movement
    // that has one, the command comes from a version that does not know it (ADR 0014).
    exchange: Schema.optional(Schema.NullOr(operationExchange)),
  }),
)

/** Create-payload shape per entity type, mirroring each repository's `Create*Input`. */
const entityCreateFields = {
  account: {
    name: nonEmpty,
    kind: accountKind,
    currency: nonEmpty,
    openingBalance: finite,
    isArchived: optionalBoolean,
    isManualClose: optionalBoolean,
  },
  category: {
    name: nonEmpty,
    kind: transactionType,
    sortOrder: Schema.optional(int),
    emoji: optionalText,
  },
  transaction: {
    accountId: nonEmpty,
    categoryId: optionalText,
    // A saving (cash account) or an investment (investment account) carries one; it travels
    // in the movement's own command (ADR 0007).
    destinationAccountId: optionalText,
    type: transactionType,
    date: nonEmpty,
    description: optionalText,
    amount: finite,
    currency: nonEmpty,
    // `time` and `declared` are the movement's own, not the operation's: a
    // gasto can carry an hour and be marked as declarado too (ADR 0002).
    time: optionalText,
    declared: optionalBoolean,
    // 1-12; `null` counts the movement in the month of its date.
    accountingMonth: Schema.optional(Schema.NullOr(intInRange(1, 12))),
    // The natural key of a subscription charge. Absent in any other movement, and in
    // the charges of a client from before the key existed.
    subscriptionId: optionalText,
    subscriptionChargeDate: Schema.optional(Schema.NullOr(isoDate)),
    // Nested, so amount and operation are written in the same command and
    // cannot drift apart. `null` says this movement has no operation.
    operation: Schema.optional(Schema.NullOr(transactionOperationSchema.schema)),
  },
  subscription: {
    name: nonEmpty,
    categoryId: optionalText,
    accountId: optionalText,
    amount: finite,
    currency: nonEmpty,
    startDate: isoDate,
    nextChargeDate: isoDate,
    frequency: nonEmpty,
    isActive: optionalBoolean,
  },
  recurringRule: {
    name: nonEmpty,
    type: transactionType,
    accountId: optionalText,
    destinationAccountId: optionalText,
    categoryId: optionalText,
    amount: finite,
    currency: nonEmpty,
    frequency: nonEmpty,
    interval: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    startDate: optionalText,
    endDate: optionalText,
    lastExecutionDate: optionalText,
    nextRunDate: optionalText,
    ...operationFields,
    status: Schema.optional(Schema.String),
  },
  pendingMovement: {
    recurringRuleId: nonEmpty,
    accountId: optionalText,
    destinationAccountId: optionalText,
    categoryId: optionalText,
    amount: finite,
    currency: nonEmpty,
    dueDate: nonEmpty,
    // 1-12; `null` counts the pending in the month of its due date (#573).
    accountingMonth: Schema.optional(Schema.NullOr(intInRange(1, 12))),
    type: Schema.optional(Schema.NullOr(transactionType)),
    description: optionalText,
    ...operationFields,
    transactionId: optionalText,
    ruleSnapshot: optionalText,
    status: Schema.optional(Schema.String),
  },
  budgetEntry: {
    categoryId: nonEmpty,
    year: int,
    month: intInRange(1, 12),
    amount: finite,
    currency: nonEmpty,
  },
  goal: {
    key: nonEmpty,
    categoryId: optionalText,
    name: nonEmpty,
    targetYear: Schema.optional(Schema.NullOr(int)),
    targetMonth: Schema.optional(Schema.NullOr(int)),
    monthlyAmount: Schema.optional(nullableFinite),
    targetAmount: finite,
    currency: nonEmpty,
  },
  contribution: {
    date: nonEmpty,
    amount: finite,
    currency: nonEmpty,
    portfolioDate: optionalText,
    portfolioValue: Schema.optional(nullableFinite),
    flow: Schema.optional(nullableFinite),
    allocations: Schema.optional(Schema.Array(contributionAllocation)),
  },
  userInstrument: {
    instrumentId: optionalText,
    ...instrumentCatalogFields,
  },
  wealthSnapshot: {
    snapshotDate: nonEmpty,
    year: int,
    month: intInRange(1, 12),
    balances: Schema.optional(Schema.Array(wealthSnapshotBalance)),
  },
  stockeventsMapping: {
    categoryId: optionalText,
    stockeventsSymbol: nonEmpty,
    sync: optionalBoolean,
    watchlistId: optionalText,
    hidden: optionalBoolean,
  },
  stockeventsCashEntry: {
    contributionDate: isoDate,
    accountId: optionalText,
    watchlistId: nonEmpty,
    syncedAmount: finite,
    currency: nonEmpty,
  },
} satisfies Record<SyncEntityType, Schema.Struct.Fields>

/**
 * What a `create` command may actually carry: the per-entity shape above plus
 * `id`, the identity the client minted for the entity (ADR 0001).
 *
 * Kept apart from `entityCreateSchemas` on purpose — the update schemas below
 * derive from that map, and an entity's identity is not a patchable field.
 */
const clientIdentityFields = { id: Schema.optional(nonEmpty) }

type CreateFields = typeof entityCreateFields
type PayloadFields = {
  [K in keyof CreateFields]: CreateFields[K] & typeof clientIdentityFields
}
type PartialFields<F> = F extends Schema.Struct.Fields
  ? { [P in keyof F]: Schema.optionalKey<F[P] extends Schema.Constraint ? F[P] : never> }
  : never
type UpdateFields = {
  [K in keyof CreateFields]: PartialFields<CreateFields[K]> &
    (K extends 'wealthSnapshot' ? typeof snapshotChangeFields : unknown)
}

/**
 * What an edit of a snapshot carries, merged by account over what is stored. `balances`, the whole
 * list, replaces it: still accepted from queues written before this existed.
 */
const snapshotChangeFields = {
  balanceChanges: Schema.optional(Schema.Array(wealthSnapshotBalanceChange)),
}

const payloadFields = Object.fromEntries(
  Object.entries(entityCreateFields).map(([entityType, fields]) => [
    entityType,
    { ...fields, ...clientIdentityFields },
  ]),
) as PayloadFields

const updateFields = {
  ...Object.fromEntries(
    Object.entries(entityCreateFields).map(([entityType, fields]) => [
      entityType,
      Object.fromEntries(
        Object.entries(fields).map(([field, schema]) => [field, Schema.optionalKey(schema)]),
      ),
    ]),
  ),
  wealthSnapshot: {
    ...Object.fromEntries(
      Object.entries(entityCreateFields.wealthSnapshot).map(([field, schema]) => [
        field,
        Schema.optionalKey(schema),
      ]),
    ),
    ...snapshotChangeFields,
  },
  // These four entities accept a deliberately narrower patch than their
  // create payload: identity and grouping live outside the editable fields.
  budgetEntry: { amount: Schema.optional(finite), currency: Schema.optional(nonEmpty) },
  userInstrument: {
    ...instrumentCatalogFields,
  },
  stockeventsMapping: {
    categoryId: optionalText,
    stockeventsSymbol: Schema.optional(nonEmpty),
    sync: optionalBoolean,
    watchlistId: optionalText,
    hidden: optionalBoolean,
  },
  stockeventsCashEntry: {
    contributionDate: Schema.optional(isoDate),
    accountId: optionalText,
    watchlistId: Schema.optional(nonEmpty),
    syncedAmount: Schema.optional(finite),
    currency: Schema.optional(nonEmpty),
  },
} as unknown as UpdateFields

type EntitySchema = Schema.Schema<Record<string, unknown>>

const createSchemas = Object.fromEntries(
  Object.entries(entityCreateFields).map(([entityType, fields]) => [
    entityType,
    Schema.Struct(fields),
  ]),
) as unknown as Record<SyncEntityType, EntitySchema>

const payloadSchemas = Object.fromEntries(
  Object.entries(payloadFields).map(([entityType, fields]) => [entityType, Schema.Struct(fields)]),
) as unknown as Record<SyncEntityType, EntitySchema>

const updateSchemas = Object.fromEntries(
  Object.entries(updateFields).map(([entityType, fields]) => [entityType, Schema.Struct(fields)]),
) as unknown as Record<SyncEntityType, EntitySchema>

/**
 * The validated payload shapes per entity, as types (#619). The server entity
 * registry binds each one to its Drizzle table: a field that leaves the
 * command without leaving the registry entry (or a column that leaves the
 * table) is a compile error there.
 */
export type EntityCreatePayload<T extends SyncEntityType> = Schema.Schema.Type<
  Schema.Struct<PayloadFields[T]>
>
export type EntityUpdatePayload<T extends SyncEntityType> = Schema.Schema.Type<
  Schema.Struct<UpdateFields[T]>
>

export const entityCreateSchemas: Record<
  SyncEntityType,
  Validator<Record<string, unknown>>
> = Object.fromEntries(
  Object.entries(createSchemas).map(([entityType, schema]) => [entityType, validator(schema)]),
) as Record<SyncEntityType, Validator<Record<string, unknown>>>

export const entityCreatePayloadSchemas: Record<
  SyncEntityType,
  Validator<Record<string, unknown>>
> = Object.fromEntries(
  Object.entries(payloadSchemas).map(([entityType, schema]) => [entityType, validator(schema)]),
) as Record<SyncEntityType, Validator<Record<string, unknown>>>

/** Update-payload (patch) shape per entity type — every field optional. */
export const entityUpdateSchemas: Record<
  SyncEntityType,
  Validator<Record<string, unknown>>
> = Object.fromEntries(
  Object.entries(updateSchemas).map(([entityType, schema]) => [entityType, validator(schema)]),
) as Record<SyncEntityType, Validator<Record<string, unknown>>>

/**
 * Read-model row decoding (#620): one Effect schema per entity, living here
 * with the rest of the shared registry, that takes a server row
 * (repository shape: major-unit amounts, `isActive`/`isArchived` flags,
 * `amount`/`name` on movement templates…) and decodes it once to the shape
 * the client's read model and `State` use (`active`, `archived`,
 * `description` on a rule, `ruleId`/`occurrenceDate` on a pending…).
 *
 * - The decoded type carries `version` when the row had one: optimistic
 *   concurrency reads it from the `State` entity it decoded into (#624),
 *   so it must survive the decode.
 * - `transaction` flattens its nested `tradeDetail` into the movement's
 *   own fields here (#623, via the Operation module): the decoded row is
 *   the `State` shape, with no movement special case downstream.
 *   `userInstrument` keeps its row shape (#622 cites it separately).
 * - A field of the wrong type rejects the whole row at the door (#620):
 *   nothing downstream coerces it back to `0` or `''`.
 * - The encode side is the inverse mapping where one exists; the client
 *   only decodes, and the transaction codec is decode-only (nesting lives
 *   in the Operation module, `#623`).
 */
const flagValue = Schema.Union([Schema.Boolean, Schema.Literals([0, 1])])
const flagToBool = (value: boolean | 0 | 1 | undefined): boolean => value === true || value === 1
const optionalFlag = Schema.optional(flagValue)
const optionalVersion = Schema.optional(nonNegativeInt)
const monthLiteral = Schema.Literals([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
const monthInRange = intInRange(1, 12)

/** A nullable reference as the `State` names it: trimmed, empty becomes `null`. */
const cleanId = (value: string | null | undefined): string | null => {
  const trimmed = (value ?? '').trim()
  return trimmed || null
}

function rowCodec<From extends Schema.Top, To extends Schema.Top>(
  from: From,
  to: To,
  decode: (row: Schema.Schema.Type<From>) => Schema.Schema.Type<To>,
  encode?: (decoded: Schema.Schema.Type<To>) => Schema.Schema.Type<From>,
) {
  // `decodeTo` speaks in Encoded/Type views; for the plain structs here both
  // coincide, which the generic signature cannot prove — cast at this seam.
  // A codec without an encode is decode-only (forbidden encoding): the
  // transaction codec is one, so `src/lib/operation.ts` stays the single
  // flatten/nest module and this schema only flattens on the way in.
  return from.pipe(
    Schema.decodeTo(to, {
      decode: SchemaGetter.transform(decode),
      encode: encode ? SchemaGetter.transform(encode) : (SchemaGetter.forbiddenEncoding as never),
    } as never),
  )
}

const accountRow = Schema.Struct({
  id: nonEmpty,
  name: nonEmpty,
  kind: accountKind,
  currency: Schema.optional(Schema.String),
  openingBalance: finite,
  isArchived: optionalFlag,
  isManualClose: optionalFlag,
  version: optionalVersion,
})
const accountDecoded = Schema.Struct({
  id: nonEmpty,
  kind: accountKind,
  name: Schema.String,
  openingBalance: finite,
  archived: Schema.optional(Schema.Boolean),
  /** Kept by hand: the month close does not say what it lacks (#703). */
  manualClose: Schema.optional(Schema.Boolean),
  version: optionalVersion,
})
const accountRowCodec = rowCodec(
  accountRow,
  accountDecoded,
  (row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    openingBalance: row.openingBalance,
    ...(flagToBool(row.isArchived) ? { archived: true as const } : {}),
    ...(flagToBool(row.isManualClose) ? { manualClose: true as const } : {}),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    name: decoded.name,
    kind: decoded.kind,
    openingBalance: decoded.openingBalance,
    isArchived: decoded.archived ?? false,
    isManualClose: decoded.manualClose ?? false,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const categoryRow = Schema.Struct({
  id: nonEmpty,
  name: nonEmpty,
  kind: transactionType,
  sortOrder: Schema.optional(int),
  emoji: optionalText,
  version: optionalVersion,
})
const categoryDecoded = Schema.Struct({
  id: nonEmpty,
  kind: transactionType,
  name: Schema.String,
  sortOrder: int,
  emoji: Schema.optional(Schema.NullOr(Schema.String)),
  version: optionalVersion,
})
const categoryRowCodec = rowCodec(
  categoryRow,
  categoryDecoded,
  (row) => ({
    id: row.id,
    kind: row.kind,
    name: row.name,
    sortOrder: row.sortOrder ?? 0,
    // Sin emoji en el State cuando la fila no trae uno usable (null o vacío).
    ...(row.emoji ? { emoji: row.emoji } : {}),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    name: decoded.name,
    kind: decoded.kind,
    sortOrder: decoded.sortOrder,
    ...(decoded.emoji !== undefined ? { emoji: decoded.emoji } : {}),
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const tradeDetailRow = Schema.Struct({
  symbol: optionalText,
  instrumentId: optionalText,
  side: investmentSide,
  units: finite,
  unitPrice: finite,
  fee: finite,
  currency: Schema.optional(nullableString),
  exchange: Schema.optional(Schema.NullOr(operationExchange)),
})

const transactionRow = Schema.Struct({
  id: nonEmpty,
  accountId: Schema.optional(nullableString),
  categoryId: Schema.optional(nullableString),
  destinationAccountId: Schema.optional(nullableString),
  type: transactionType,
  date: nonEmpty,
  description: Schema.optional(nullableString),
  amount: finite,
  currency: Schema.optional(nonEmpty),
  time: Schema.optional(nullableString),
  declared: optionalFlag,
  accountingMonth: Schema.optional(Schema.NullOr(monthInRange)),
  subscriptionId: Schema.optional(nullableString),
  subscriptionChargeDate: Schema.optional(nullableString),
  tradeDetail: Schema.optional(Schema.NullOr(tradeDetailRow)),
  createdAt: Schema.optional(Schema.String),
  version: optionalVersion,
})
const transactionDecoded = Schema.Struct({
  id: nonEmpty,
  date: Schema.String,
  accountingMonth: Schema.NullOr(monthInRange),
  type: transactionType,
  accountId: Schema.String,
  destinationAccountId: Schema.NullOr(Schema.String),
  categoryId: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  amount: finite,
  currency: Schema.String,
  time: Schema.NullOr(Schema.String),
  declared: Schema.Boolean,
  subscriptionId: Schema.optional(Schema.String),
  subscriptionChargeDate: Schema.optional(Schema.String),
  // The operation flattened (#623): the decoded movement carries the same
  // fields the `State` holds, so no downstream reader special-cases it.
  instrumentId: Schema.optional(Schema.String),
  symbol: Schema.optional(Schema.NullOr(Schema.String)),
  side: Schema.optional(investmentSide),
  units: Schema.optional(finite),
  unitPrice: Schema.optional(finite),
  fee: Schema.optional(finite),
  exchange: Schema.optional(operationExchange),
  createdAt: Schema.optional(Schema.String),
  version: optionalVersion,
})
const transactionRowCodec = rowCodec(
  transactionRow,
  transactionDecoded,
  (row) => ({
    id: row.id,
    date: row.date,
    accountingMonth: row.accountingMonth ?? null,
    type: row.type,
    accountId: row.accountId ?? '',
    destinationAccountId: cleanId(row.destinationAccountId),
    categoryId: cleanId(row.categoryId),
    description: row.description ?? null,
    amount: row.amount,
    currency: row.currency ?? '',
    time: row.time ?? null,
    declared: flagToBool(row.declared),
    ...(row.subscriptionId && row.subscriptionChargeDate
      ? { subscriptionId: row.subscriptionId, subscriptionChargeDate: row.subscriptionChargeDate }
      : {}),
    ...(row.tradeDetail ? flattenOperation(row.tradeDetail) : {}),
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  // No encode: nesting a decoded movement back into a row is the Operation
  // module's job (`nestOperation`/`tradeDetailOf` in `../operation`), used
  // by the command builder and the export — this codec only decodes.
)

const subscriptionRow = Schema.Struct({
  id: nonEmpty,
  name: nonEmpty,
  categoryId: Schema.optional(nullableString),
  accountId: Schema.optional(nullableString),
  amount: finite,
  currency: Schema.optional(Schema.String),
  frequency: nonEmpty,
  startDate: Schema.optional(nullableString),
  nextChargeDate: Schema.optional(nullableString),
  isActive: optionalFlag,
  createdAt: Schema.optional(Schema.String),
  version: optionalVersion,
})
const subscriptionDecoded = Schema.Struct({
  id: nonEmpty,
  name: Schema.String,
  amount: finite,
  accountId: Schema.String,
  categoryId: Schema.NullOr(Schema.String),
  frequency: Schema.String,
  startDate: Schema.NullOr(Schema.String),
  nextChargeDate: Schema.NullOr(Schema.String),
  active: Schema.Boolean,
  createdAt: Schema.optional(Schema.String),
  version: optionalVersion,
})
const subscriptionRowCodec = rowCodec(
  subscriptionRow,
  subscriptionDecoded,
  (row) => ({
    id: row.id,
    name: row.name,
    amount: row.amount,
    accountId: row.accountId ?? '',
    categoryId: cleanId(row.categoryId),
    frequency: row.frequency,
    startDate: row.startDate ?? null,
    nextChargeDate: row.nextChargeDate ?? null,
    // La columna tiene default activo (1); el booleano de la fila ya lo trae resuelto.
    active: row.isActive === undefined ? true : flagToBool(row.isActive),
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    name: decoded.name,
    categoryId: decoded.categoryId,
    accountId: decoded.accountId,
    amount: decoded.amount,
    frequency: decoded.frequency,
    startDate: decoded.startDate,
    nextChargeDate: decoded.nextChargeDate,
    isActive: decoded.active,
    ...(decoded.createdAt !== undefined ? { createdAt: decoded.createdAt } : {}),
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

/** Operation columns a rule/pending carries flat; `null` on the row means absent in the State. */
const operationRowFields = {
  instrumentId: Schema.optional(nullableString),
  side: Schema.optional(Schema.NullOr(investmentSide)),
  units: Schema.optional(nullableFinite),
  unitPrice: Schema.optional(nullableFinite),
  fee: Schema.optional(nullableFinite),
  time: Schema.optional(nullableString),
}
const operationDecodedFields = {
  instrumentId: Schema.optional(Schema.String),
  side: Schema.optional(investmentSide),
  units: Schema.optional(finite),
  unitPrice: Schema.optional(finite),
  fee: Schema.optional(finite),
  time: Schema.optional(Schema.String),
}
type InvestmentSideValue = Schema.Schema.Type<typeof investmentSide>
const decodeOperationFields = (row: {
  instrumentId?: string | null
  side?: InvestmentSideValue | null
  units?: number | null
  unitPrice?: number | null
  fee?: number | null
  time?: string | null
}) => ({
  ...(row.instrumentId != null ? { instrumentId: row.instrumentId } : {}),
  ...(row.side != null ? { side: row.side } : {}),
  ...(row.units != null ? { units: row.units } : {}),
  ...(row.unitPrice != null ? { unitPrice: row.unitPrice } : {}),
  ...(row.fee != null ? { fee: row.fee } : {}),
  ...(row.time != null ? { time: row.time } : {}),
})
const encodeOperationFields = (decoded: {
  instrumentId?: string
  side?: InvestmentSideValue
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
}) => ({
  instrumentId: decoded.instrumentId ?? null,
  side: decoded.side ?? null,
  units: decoded.units ?? null,
  unitPrice: decoded.unitPrice ?? null,
  fee: decoded.fee ?? null,
  time: decoded.time ?? null,
})

const recurringRuleRow = Schema.Struct({
  id: nonEmpty,
  name: nonEmpty,
  type: transactionType,
  accountId: Schema.optional(nullableString),
  destinationAccountId: Schema.optional(nullableString),
  categoryId: Schema.optional(nullableString),
  amount: finite,
  currency: Schema.optional(Schema.String),
  frequency: nonEmpty,
  interval: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  startDate: Schema.optional(nullableString),
  endDate: Schema.optional(nullableString),
  lastExecutionDate: Schema.optional(nullableString),
  nextRunDate: Schema.optional(nullableString),
  ...operationRowFields,
  status: Schema.optional(Schema.String),
  version: optionalVersion,
})
const recurringRuleDecoded = Schema.Struct({
  id: nonEmpty,
  type: transactionType,
  accountId: Schema.String,
  destinationAccountId: Schema.NullOr(Schema.String),
  categoryId: Schema.NullOr(Schema.String),
  description: Schema.String,
  amount: finite,
  ...operationDecodedFields,
  frequency: Schema.String,
  interval: int,
  startDate: Schema.String,
  endDate: Schema.NullOr(Schema.String),
  active: Schema.Boolean,
  lastExecutionDate: Schema.NullOr(Schema.String),
  nextOccurrenceDate: Schema.NullOr(Schema.String),
  version: optionalVersion,
})
const recurringRuleRowCodec = rowCodec(
  recurringRuleRow,
  recurringRuleDecoded,
  (row) => ({
    id: row.id,
    type: row.type,
    accountId: row.accountId ?? '',
    destinationAccountId: cleanId(row.destinationAccountId),
    categoryId: cleanId(row.categoryId),
    description: row.name,
    amount: row.amount,
    ...decodeOperationFields(row),
    frequency: row.frequency,
    interval: row.interval ?? 1,
    startDate: row.startDate ?? row.nextRunDate ?? '',
    endDate: row.endDate ?? null,
    active: row.status === 'active',
    lastExecutionDate: row.lastExecutionDate ?? null,
    nextOccurrenceDate: row.nextRunDate ?? null,
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    name: decoded.description,
    type: decoded.type,
    accountId: decoded.accountId,
    destinationAccountId: decoded.destinationAccountId,
    categoryId: decoded.categoryId,
    amount: decoded.amount,
    ...encodeOperationFields(decoded),
    frequency: decoded.frequency,
    interval: decoded.interval,
    startDate: decoded.startDate,
    endDate: decoded.endDate,
    lastExecutionDate: decoded.lastExecutionDate,
    nextRunDate: decoded.nextOccurrenceDate,
    status: decoded.active ? 'active' : 'paused',
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const pendingMovementRow = Schema.Struct({
  id: nonEmpty,
  // #656: nullable when a fulfilled occurrence survives its deleted rule.
  recurringRuleId: Schema.optional(nullableString),
  accountId: Schema.optional(nullableString),
  destinationAccountId: Schema.optional(nullableString),
  categoryId: Schema.optional(nullableString),
  amount: finite,
  currency: Schema.optional(Schema.String),
  dueDate: nonEmpty,
  accountingMonth: Schema.optional(Schema.NullOr(monthInRange)),
  type: Schema.optional(Schema.NullOr(transactionType)),
  description: Schema.optional(nullableString),
  ...operationRowFields,
  transactionId: Schema.optional(nullableString),
  ruleSnapshot: Schema.optional(nullableString),
  status: Schema.optional(Schema.String),
  createdAt: Schema.optional(nullableString),
  updatedAt: Schema.optional(nullableString),
  version: optionalVersion,
})
const pendingMovementDecoded = Schema.Struct({
  id: nonEmpty,
  occurrenceKey: Schema.String,
  ruleId: Schema.String,
  occurrenceDate: Schema.String,
  accountingMonth: Schema.NullOr(monthInRange),
  type: transactionType,
  accountId: Schema.String,
  destinationAccountId: Schema.NullOr(Schema.String),
  categoryId: Schema.NullOr(Schema.String),
  description: Schema.String,
  amount: finite,
  ...operationDecodedFields,
  status: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  transactionId: Schema.NullOr(Schema.String),
  /** Snapshot of the rule that created the occurrence (#656); optional for unacknowledged creates. */
  ruleSnapshot: Schema.optional(Schema.String),
  version: optionalVersion,
})
function ruleIdFromSnapshot(snapshot: string | null | undefined): string | null {
  if (!snapshot) return null
  try {
    const parsed = JSON.parse(snapshot) as { id?: unknown }
    return typeof parsed?.id === 'string' && parsed.id ? parsed.id : null
  } catch {
    return null
  }
}
const pendingMovementRowCodec = rowCodec(
  pendingMovementRow,
  pendingMovementDecoded,
  (row) => {
    const ruleSnapshot = row.ruleSnapshot ?? null
    // A fulfilled occurrence keeps its history after its rule is deleted: its
    // rule id is read from the snapshot when the FK was set to NULL.
    const ruleId = row.recurringRuleId ?? ruleIdFromSnapshot(ruleSnapshot) ?? ''
    return {
      id: row.id,
      occurrenceKey: ruleId ? `${ruleId}:${row.dueDate}` : `${row.id}:${row.dueDate}`,
      ruleId,
      occurrenceDate: row.dueDate,
      accountingMonth: row.accountingMonth ?? null,
      type: row.type ?? 'expense',
      accountId: row.accountId ?? '',
      destinationAccountId: cleanId(row.destinationAccountId),
      categoryId: cleanId(row.categoryId),
      description: row.description ?? '',
      amount: row.amount,
      ...decodeOperationFields(row),
      status: row.status ?? 'pending',
      createdAt: row.createdAt ?? '',
      updatedAt: row.updatedAt ?? '',
      transactionId: row.transactionId ?? null,
      ...(ruleSnapshot !== null ? { ruleSnapshot } : {}),
      ...(row.version !== undefined ? { version: row.version } : {}),
    }
  },
  (decoded) => ({
    id: decoded.id,
    recurringRuleId: decoded.ruleId || null,
    accountId: decoded.accountId,
    destinationAccountId: decoded.destinationAccountId,
    categoryId: decoded.categoryId,
    amount: decoded.amount,
    dueDate: decoded.occurrenceDate,
    accountingMonth: decoded.accountingMonth,
    type: decoded.type,
    description: decoded.description,
    ...encodeOperationFields(decoded),
    transactionId: decoded.transactionId,
    ...(decoded.ruleSnapshot !== undefined ? { ruleSnapshot: decoded.ruleSnapshot } : {}),
    status: decoded.status,
    createdAt: decoded.createdAt,
    updatedAt: decoded.updatedAt,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const budgetEntryRow = Schema.Struct({
  id: nonEmpty,
  categoryId: nonEmpty,
  year: int,
  month: monthInRange,
  amount: finite,
  currency: Schema.optional(Schema.String),
  version: optionalVersion,
})
const budgetEntryDecoded = Schema.Struct({
  id: nonEmpty,
  categoryId: Schema.String,
  year: int,
  month: monthLiteral,
  amount: finite,
  version: optionalVersion,
})
const budgetEntryRowCodec = rowCodec(
  budgetEntryRow,
  budgetEntryDecoded,
  (row) => ({
    id: row.id,
    categoryId: row.categoryId,
    year: row.year,
    month: row.month as Schema.Schema.Type<typeof monthLiteral>,
    amount: row.amount,
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    categoryId: decoded.categoryId,
    year: decoded.year,
    month: decoded.month,
    amount: decoded.amount,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const goalRow = Schema.Struct({
  id: nonEmpty,
  key: nonEmpty,
  categoryId: Schema.optional(nullableString),
  name: nonEmpty,
  targetYear: Schema.optional(Schema.NullOr(int)),
  targetMonth: Schema.optional(Schema.NullOr(int)),
  monthlyAmount: Schema.optional(nullableFinite),
  targetAmount: finite,
  currency: Schema.optional(Schema.String),
  version: optionalVersion,
})
const goalDecoded = Schema.Struct({
  id: nonEmpty,
  key: Schema.String,
  categoryId: Schema.NullOr(Schema.String),
  name: Schema.String,
  targetYear: Schema.NullOr(int),
  targetMonth: Schema.NullOr(int),
  monthlyAmount: Schema.NullOr(finite),
  targetAmount: finite,
  version: optionalVersion,
})
const goalRowCodec = rowCodec(
  goalRow,
  goalDecoded,
  (row) => ({
    id: row.id,
    key: row.key,
    categoryId: cleanId(row.categoryId),
    name: row.name,
    targetYear: row.targetYear ?? null,
    targetMonth: row.targetMonth ?? null,
    monthlyAmount: row.monthlyAmount ?? null,
    targetAmount: row.targetAmount,
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    key: decoded.key,
    categoryId: decoded.categoryId,
    name: decoded.name,
    targetYear: decoded.targetYear,
    targetMonth: decoded.targetMonth,
    monthlyAmount: decoded.monthlyAmount,
    targetAmount: decoded.targetAmount,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const contributionAllocationRow = Schema.Struct({
  accountId: Schema.optional(nullableString),
  amount: finite,
})
const contributionRow = Schema.Struct({
  id: nonEmpty,
  date: nonEmpty,
  amount: finite,
  currency: Schema.optional(Schema.String),
  portfolioDate: Schema.optional(nullableString),
  portfolioValue: Schema.optional(nullableFinite),
  flow: Schema.optional(nullableFinite),
  allocations: Schema.optional(Schema.Array(contributionAllocationRow)),
  version: optionalVersion,
})
const contributionDecoded = Schema.Struct({
  id: nonEmpty,
  date: Schema.String,
  amount: finite,
  portfolioDate: Schema.NullOr(Schema.String),
  portfolioValue: Schema.NullOr(finite),
  flow: Schema.NullOr(finite),
  allocations: Schema.Array(
    Schema.Struct({ accountId: Schema.NullOr(Schema.String), amount: finite }),
  ),
  version: optionalVersion,
})
const contributionRowCodec = rowCodec(
  contributionRow,
  contributionDecoded,
  (row) => ({
    id: row.id,
    date: row.date,
    amount: row.amount,
    portfolioDate: row.portfolioDate ?? null,
    portfolioValue: row.portfolioValue ?? null,
    flow: row.flow ?? null,
    allocations: (row.allocations ?? []).map((allocation) => ({
      accountId: allocation.accountId ?? null,
      amount: allocation.amount,
    })),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    date: decoded.date,
    amount: decoded.amount,
    portfolioDate: decoded.portfolioDate,
    portfolioValue: decoded.portfolioValue,
    flow: decoded.flow,
    allocations: decoded.allocations,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const userInstrumentRow = Schema.Struct({
  id: nonEmpty,
  instrumentId: Schema.optional(nullableString),
  symbol: Schema.optional(nullableString),
  market: Schema.optional(nullableString),
  type: Schema.optional(nullableString),
  currency: Schema.optional(nullableString),
  provider: Schema.optional(nullableString),
  quoteSymbol: Schema.optional(nullableString),
  version: optionalVersion,
})
const userInstrumentDecoded = Schema.Struct({
  id: nonEmpty,
  instrumentId: Schema.NullOr(Schema.String),
  symbol: Schema.NullOr(Schema.String),
  market: Schema.NullOr(Schema.String),
  type: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  provider: Schema.NullOr(Schema.String),
  quoteSymbol: Schema.NullOr(Schema.String),
  version: optionalVersion,
})
const userInstrumentRowCodec = rowCodec(
  userInstrumentRow,
  userInstrumentDecoded,
  (row) => ({
    id: row.id,
    instrumentId: row.instrumentId ?? null,
    symbol: row.symbol ?? null,
    market: row.market ?? null,
    type: row.type ?? null,
    currency: row.currency ?? null,
    provider: row.provider ?? null,
    quoteSymbol: row.quoteSymbol ?? null,
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    instrumentId: decoded.instrumentId,
    symbol: decoded.symbol,
    market: decoded.market,
    type: decoded.type,
    currency: decoded.currency,
    provider: decoded.provider,
    quoteSymbol: decoded.quoteSymbol,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const wealthSnapshotBalanceRow = Schema.Struct({
  accountId: Schema.optional(nullableString),
  balance: finite,
  currency: Schema.optional(Schema.String),
  parts: closeParts,
})
const wealthSnapshotRow = Schema.Struct({
  id: nonEmpty,
  snapshotDate: Schema.optional(nullableString),
  year: int,
  month: monthInRange,
  balances: Schema.optional(Schema.Array(wealthSnapshotBalanceRow)),
  version: optionalVersion,
})
const wealthSnapshotDecoded = Schema.Struct({
  id: nonEmpty,
  year: int,
  month: monthLiteral,
  balances: Schema.Array(
    Schema.Struct({
      accountId: Schema.NullOr(Schema.String),
      balance: finite,
      parts: closeParts,
    }),
  ),
  version: optionalVersion,
})
const wealthSnapshotRowCodec = rowCodec(
  wealthSnapshotRow,
  wealthSnapshotDecoded,
  (row) => ({
    id: row.id,
    year: row.year,
    month: row.month as Schema.Schema.Type<typeof monthLiteral>,
    balances: (row.balances ?? []).map((balance) => ({
      accountId: balance.accountId ?? null,
      balance: balance.balance,
      ...(balance.parts ? { parts: balance.parts } : {}),
    })),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    year: decoded.year,
    month: decoded.month,
    balances: decoded.balances,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const stockeventsMappingRow = Schema.Struct({
  id: nonEmpty,
  categoryId: Schema.optional(nullableString),
  stockeventsSymbol: nonEmpty,
  sync: optionalFlag,
  watchlistId: Schema.optional(nullableString),
  hidden: optionalFlag,
  version: optionalVersion,
})
const stockeventsMappingDecoded = Schema.Struct({
  id: nonEmpty,
  categoryId: Schema.NullOr(Schema.String),
  stockeventsSymbol: Schema.String,
  sync: Schema.Boolean,
  watchlistId: Schema.NullOr(Schema.String),
  hidden: Schema.Boolean,
  version: optionalVersion,
})
const stockeventsMappingRowCodec = rowCodec(
  stockeventsMappingRow,
  stockeventsMappingDecoded,
  (row) => ({
    id: row.id,
    categoryId: cleanId(row.categoryId),
    stockeventsSymbol: row.stockeventsSymbol,
    sync: flagToBool(row.sync),
    watchlistId: row.watchlistId ?? null,
    hidden: flagToBool(row.hidden),
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    categoryId: decoded.categoryId,
    stockeventsSymbol: decoded.stockeventsSymbol,
    sync: decoded.sync,
    watchlistId: decoded.watchlistId,
    hidden: decoded.hidden,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const stockeventsCashEntryRow = Schema.Struct({
  id: nonEmpty,
  contributionDate: nonEmpty,
  accountId: Schema.optional(nullableString),
  watchlistId: nonEmpty,
  syncedAmount: finite,
  currency: Schema.optional(Schema.String),
  version: optionalVersion,
})
const stockeventsCashEntryDecoded = Schema.Struct({
  id: nonEmpty,
  contributionDate: Schema.String,
  accountId: Schema.NullOr(Schema.String),
  watchlistId: Schema.String,
  syncedAmount: finite,
  version: optionalVersion,
})
const stockeventsCashEntryRowCodec = rowCodec(
  stockeventsCashEntryRow,
  stockeventsCashEntryDecoded,
  (row) => ({
    id: row.id,
    contributionDate: row.contributionDate,
    accountId: row.accountId ?? null,
    watchlistId: row.watchlistId,
    syncedAmount: row.syncedAmount,
    ...(row.version !== undefined ? { version: row.version } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    contributionDate: decoded.contributionDate,
    accountId: decoded.accountId,
    watchlistId: decoded.watchlistId,
    syncedAmount: decoded.syncedAmount,
    ...(decoded.version !== undefined ? { version: decoded.version } : {}),
  }),
)

const entityRowCodecs = {
  account: accountRowCodec,
  category: categoryRowCodec,
  transaction: transactionRowCodec,
  subscription: subscriptionRowCodec,
  recurringRule: recurringRuleRowCodec,
  pendingMovement: pendingMovementRowCodec,
  budgetEntry: budgetEntryRowCodec,
  goal: goalRowCodec,
  contribution: contributionRowCodec,
  userInstrument: userInstrumentRowCodec,
  wealthSnapshot: wealthSnapshotRowCodec,
  stockeventsMapping: stockeventsMappingRowCodec,
  stockeventsCashEntry: stockeventsCashEntryRowCodec,
} satisfies Record<SyncEntityType, Schema.Top>

const entityDecodedTargets = {
  account: accountDecoded,
  category: categoryDecoded,
  transaction: transactionDecoded,
  subscription: subscriptionDecoded,
  recurringRule: recurringRuleDecoded,
  pendingMovement: pendingMovementDecoded,
  budgetEntry: budgetEntryDecoded,
  goal: goalDecoded,
  contribution: contributionDecoded,
  userInstrument: userInstrumentDecoded,
  wealthSnapshot: wealthSnapshotDecoded,
  stockeventsMapping: stockeventsMappingDecoded,
  stockeventsCashEntry: stockeventsCashEntryDecoded,
} satisfies Record<SyncEntityType, Schema.Top>

/** The read-model entity each collection holds after decoding its server row (#620). */
export type DecodedSyncEntity<T extends SyncEntityType> = Schema.Schema.Type<
  (typeof entityDecodedTargets)[T]
>
export type DecodedAccount = DecodedSyncEntity<'account'>
export type DecodedCategory = DecodedSyncEntity<'category'>
export type DecodedTransaction = DecodedSyncEntity<'transaction'>
export type DecodedSubscription = DecodedSyncEntity<'subscription'>
export type DecodedRecurringRule = DecodedSyncEntity<'recurringRule'>
export type DecodedPendingMovement = DecodedSyncEntity<'pendingMovement'>
export type DecodedBudgetEntry = DecodedSyncEntity<'budgetEntry'>
export type DecodedGoal = DecodedSyncEntity<'goal'>
export type DecodedContribution = DecodedSyncEntity<'contribution'>
export type DecodedUserInstrument = DecodedSyncEntity<'userInstrument'>
export type DecodedWealthSnapshot = DecodedSyncEntity<'wealthSnapshot'>
export type DecodedStockeventsMapping = DecodedSyncEntity<'stockeventsMapping'>
export type DecodedStockeventsCashEntry = DecodedSyncEntity<'stockeventsCashEntry'>

/** Wire row → decoded entity, per entity: the one decoder network and cache data enter through. */
export const entityRowValidators: { [T in SyncEntityType]: Validator<DecodedSyncEntity<T>> } =
  Object.fromEntries(
    Object.entries(entityRowCodecs).map(([entityType, schema]) => [
      entityType,
      validator(schema, { onExcessProperty: 'ignore' }),
    ]),
  ) as { [T in SyncEntityType]: Validator<DecodedSyncEntity<T>> }

/** Decoded entity → decoded entity, for validating what the cache already decoded. */
export const entityDecodedValidators: { [T in SyncEntityType]: Validator<DecodedSyncEntity<T>> } =
  Object.fromEntries(
    Object.entries(entityDecodedTargets).map(([entityType, schema]) => [
      entityType,
      validator(schema, { onExcessProperty: 'ignore' }),
    ]),
  ) as { [T in SyncEntityType]: Validator<DecodedSyncEntity<T>> }

/**
 * Read-only integration rows (#659): the row and decoded shapes coincide
 * (repository camelCase, booleans already normalized); decimals are canonical
 * normalized strings, never numbers, so exact values survive every layer.
 */
const integrationSyncStatus = Schema.Literals(INTEGRATION_SYNC_STATUSES)
const providerOperationCompatibility = Schema.Literals(PROVIDER_OPERATION_COMPATIBILITIES)
const movementLinkRole = Schema.Literals(MOVEMENT_LINK_ROLES)
const providerOperationSide = Schema.Literals(['buy', 'sell'])
const canonicalDecimal = Schema.String.check(
  Schema.isPattern(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/),
  Schema.isMaxLength(80),
)
const lastCounts = Schema.NullOr(Schema.Record(Schema.String, Schema.Number))

const integrationSettings = Schema.Record(Schema.String, Schema.Unknown)
const integrationConnectionRow = Schema.Struct({
  id: nonEmpty,
  provider: nonEmpty,
  accountId: Schema.optional(nullableString),
  settings: Schema.optional(Schema.NullOr(integrationSettings)),
  cursor: Schema.optional(nullableString),
  lastAttemptAt: Schema.optional(nullableString),
  lastAttemptStatus: Schema.optional(Schema.NullOr(integrationSyncStatus)),
  lastError: Schema.optional(nullableString),
  lastSuccessAt: Schema.optional(nullableString),
  lastCounts: Schema.optional(lastCounts),
  needsAttention: Schema.optional(flagValue),
  version: optionalVersion,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
})
const integrationConnectionDecoded = Schema.Struct({
  id: nonEmpty,
  provider: nonEmpty,
  accountId: Schema.NullOr(Schema.String),
  settings: Schema.optional(Schema.NullOr(integrationSettings)),
  cursor: Schema.NullOr(Schema.String),
  lastAttemptAt: Schema.NullOr(Schema.String),
  lastAttemptStatus: Schema.NullOr(integrationSyncStatus),
  lastError: Schema.NullOr(Schema.String),
  lastSuccessAt: Schema.NullOr(Schema.String),
  lastCounts,
  needsAttention: Schema.Boolean,
  version: optionalVersion,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
})
const integrationConnectionRowCodec = rowCodec(
  integrationConnectionRow,
  integrationConnectionDecoded,
  (row) => ({
    id: row.id,
    provider: row.provider,
    accountId: row.accountId ?? null,
    settings: row.settings ?? null,
    cursor: row.cursor ?? null,
    lastAttemptAt: row.lastAttemptAt ?? null,
    lastAttemptStatus: row.lastAttemptStatus ?? null,
    lastError: row.lastError ?? null,
    lastSuccessAt: row.lastSuccessAt ?? null,
    lastCounts: row.lastCounts ?? null,
    needsAttention: flagToBool(row.needsAttention),
    ...(row.version !== undefined ? { version: row.version } : {}),
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}),
  }),
)

const providerOperationRow = Schema.Struct({
  id: nonEmpty,
  connectionId: nonEmpty,
  provider: nonEmpty,
  externalId: nonEmpty,
  executedAt: Schema.optional(nullableString),
  timeZone: Schema.optional(nullableString),
  side: Schema.optional(Schema.NullOr(providerOperationSide)),
  instrumentId: Schema.optional(nullableString),
  symbol: Schema.optional(nullableString),
  quantity: Schema.optional(Schema.NullOr(canonicalDecimal)),
  unitPrice: Schema.optional(Schema.NullOr(canonicalDecimal)),
  fee: Schema.optional(Schema.NullOr(canonicalDecimal)),
  amount: Schema.optional(Schema.NullOr(canonicalDecimal)),
  currency: Schema.optional(nullableString),
  compatibility: Schema.optional(providerOperationCompatibility),
  compatibilityReason: Schema.optional(nullableString),
  version: optionalVersion,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
})
const providerOperationDecoded = Schema.Struct({
  id: nonEmpty,
  connectionId: nonEmpty,
  provider: nonEmpty,
  externalId: nonEmpty,
  executedAt: Schema.NullOr(Schema.String),
  timeZone: Schema.NullOr(Schema.String),
  side: Schema.NullOr(providerOperationSide),
  instrumentId: Schema.NullOr(Schema.String),
  symbol: Schema.NullOr(Schema.String),
  quantity: Schema.NullOr(canonicalDecimal),
  unitPrice: Schema.NullOr(canonicalDecimal),
  fee: Schema.NullOr(canonicalDecimal),
  amount: Schema.NullOr(canonicalDecimal),
  currency: Schema.NullOr(Schema.String),
  compatibility: providerOperationCompatibility,
  compatibilityReason: Schema.NullOr(Schema.String),
  version: optionalVersion,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
})
const providerOperationRowCodec = rowCodec(
  providerOperationRow,
  providerOperationDecoded,
  (row) => ({
    id: row.id,
    connectionId: row.connectionId,
    provider: row.provider,
    externalId: row.externalId,
    executedAt: row.executedAt ?? null,
    timeZone: row.timeZone ?? null,
    side: row.side ?? null,
    instrumentId: row.instrumentId ?? null,
    symbol: row.symbol ?? null,
    quantity: row.quantity ?? null,
    unitPrice: row.unitPrice ?? null,
    fee: row.fee ?? null,
    amount: row.amount ?? null,
    currency: row.currency ?? null,
    compatibility: row.compatibility ?? 'compatible',
    compatibilityReason: row.compatibilityReason ?? null,
    ...(row.version !== undefined ? { version: row.version } : {}),
    ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
    ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}),
  }),
)

const movementLinkRow = Schema.Struct({
  id: nonEmpty,
  provider: nonEmpty,
  connectionId: nonEmpty,
  providerOperationId: nonEmpty,
  transactionId: nonEmpty,
  role: Schema.optional(movementLinkRole),
  reason: Schema.optional(nullableString),
  confidence: Schema.optional(nullableString),
  linkedAt: nonEmpty,
  version: optionalVersion,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
})
const movementLinkDecoded = Schema.Struct({
  id: nonEmpty,
  provider: nonEmpty,
  connectionId: nonEmpty,
  providerOperationId: nonEmpty,
  transactionId: nonEmpty,
  role: movementLinkRole,
  reason: Schema.NullOr(Schema.String),
  confidence: Schema.NullOr(Schema.String),
  linkedAt: nonEmpty,
  version: optionalVersion,
  createdAt: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
})
const movementLinkRowCodec = rowCodec(movementLinkRow, movementLinkDecoded, (row) => ({
  id: row.id,
  provider: row.provider,
  connectionId: row.connectionId,
  providerOperationId: row.providerOperationId,
  transactionId: row.transactionId,
  role: row.role ?? 'origin',
  reason: row.reason ?? null,
  confidence: row.confidence ?? null,
  linkedAt: row.linkedAt,
  ...(row.version !== undefined ? { version: row.version } : {}),
  ...(row.createdAt !== undefined ? { createdAt: row.createdAt } : {}),
  ...(row.updatedAt !== undefined ? { updatedAt: row.updatedAt } : {}),
}))

const readOnlyRowCodecs = {
  integrationConnection: integrationConnectionRowCodec,
  providerOperation: providerOperationRowCodec,
  movementLink: movementLinkRowCodec,
} satisfies Record<ReadOnlyEntityType, Schema.Top>

const readOnlyDecodedTargets = {
  integrationConnection: integrationConnectionDecoded,
  providerOperation: providerOperationDecoded,
  movementLink: movementLinkDecoded,
} satisfies Record<ReadOnlyEntityType, Schema.Top>

export type DecodedReadOnlyEntity<T extends ReadOnlyEntityType> = Schema.Schema.Type<
  (typeof readOnlyDecodedTargets)[T]
>
export type DecodedIntegrationConnection = DecodedReadOnlyEntity<'integrationConnection'>
export type DecodedProviderOperation = DecodedReadOnlyEntity<'providerOperation'>
export type DecodedMovementLink = DecodedReadOnlyEntity<'movementLink'>

export const readOnlyEntityRowValidators: {
  [T in ReadOnlyEntityType]: Validator<DecodedReadOnlyEntity<T>>
} = Object.fromEntries(
  Object.entries(readOnlyRowCodecs).map(([entityType, schema]) => [
    entityType,
    validator(schema, { onExcessProperty: 'ignore' }),
  ]),
) as { [T in ReadOnlyEntityType]: Validator<DecodedReadOnlyEntity<T>> }

export const readOnlyEntityDecodedValidators: {
  [T in ReadOnlyEntityType]: Validator<DecodedReadOnlyEntity<T>>
} = Object.fromEntries(
  Object.entries(readOnlyDecodedTargets).map(([entityType, schema]) => [
    entityType,
    validator(schema, { onExcessProperty: 'ignore' }),
  ]),
) as { [T in ReadOnlyEntityType]: Validator<DecodedReadOnlyEntity<T>> }

/**
 * The `user_settings` singleton, decoded like an entity (#620): flag columns
 * arrive as `0`/`1` (or booleans from a settings acknowledgement) and leave
 * as booleans. Fields stay optional — a settings change payload may carry a
 * partial row, and the projection supplies the defaults.
 */
const twrLiquidityAccountRow = Schema.Struct({
  id: Schema.optional(Schema.String),
  accountId: nonEmpty,
  name: Schema.optional(nullableString),
})

const settingsRow = Schema.Struct({
  version: optionalVersion,
  currency: Schema.optional(Schema.String),
  locale: Schema.optional(nullableString),
  theme: Schema.optional(nullableString),
  onboardingPresented: optionalFlag,
  onboardingDismissed: optionalFlag,
  onboardingCompleted: optionalFlag,
  onboardingStep: Schema.optional(int),
  tourDesktopSeen: optionalFlag,
  tourMobileSeen: optionalFlag,
  dashboardLayout: Schema.optional(Schema.NullOr(dashboardLayoutSchema)),
  investmentGrouping: Schema.optional(Schema.NullOr(investmentGroupingSchema)),
  stockeventsEnabled: optionalFlag,
  stockeventsTradesToCash: optionalFlag,
  twrLiquidityAccountIds: Schema.optional(Schema.Array(nonEmpty)),
  /** Rows echoed back when a settings acknowledgement carries the TWR selection. */
  twrLiquidityAccounts: Schema.optional(Schema.Array(twrLiquidityAccountRow)),
  stockeventsCashMappings: Schema.optional(
    Schema.Array(Schema.Struct({ accountId: nullableString, watchlistId: Schema.String })),
  ),
})
const settingsDecoded = Schema.Struct({
  version: optionalVersion,
  currency: Schema.optional(Schema.String),
  locale: Schema.optional(Schema.NullOr(Schema.String)),
  theme: Schema.optional(Schema.NullOr(Schema.String)),
  onboardingPresented: Schema.optional(Schema.Boolean),
  onboardingDismissed: Schema.optional(Schema.Boolean),
  onboardingCompleted: Schema.optional(Schema.Boolean),
  onboardingStep: Schema.optional(nonNegativeInt),
  tourDesktopSeen: Schema.optional(Schema.Boolean),
  tourMobileSeen: Schema.optional(Schema.Boolean),
  dashboardLayout: Schema.optional(Schema.NullOr(dashboardLayoutSchema)),
  investmentGrouping: Schema.optional(Schema.NullOr(investmentGroupingSchema)),
  stockeventsEnabled: Schema.optional(Schema.Boolean),
  stockeventsTradesToCash: Schema.optional(Schema.Boolean),
  twrLiquidityAccountIds: Schema.optional(Schema.Array(Schema.String)),
  twrLiquidityAccounts: Schema.optional(Schema.Array(twrLiquidityAccountRow)),
  stockeventsCashMappings: Schema.optional(
    Schema.Array(
      Schema.Struct({ accountId: Schema.NullOr(Schema.String), watchlistId: Schema.String }),
    ),
  ),
})
const settingsRowCodec = rowCodec(
  settingsRow,
  settingsDecoded,
  (row) => ({
    ...(row.version !== undefined ? { version: row.version } : {}),
    ...(row.currency !== undefined ? { currency: row.currency } : {}),
    ...(row.locale !== undefined ? { locale: row.locale } : {}),
    ...(row.theme !== undefined ? { theme: row.theme } : {}),
    ...(row.onboardingPresented !== undefined
      ? { onboardingPresented: flagToBool(row.onboardingPresented) }
      : {}),
    ...(row.onboardingDismissed !== undefined
      ? { onboardingDismissed: flagToBool(row.onboardingDismissed) }
      : {}),
    ...(row.onboardingCompleted !== undefined
      ? { onboardingCompleted: flagToBool(row.onboardingCompleted) }
      : {}),
    ...(row.onboardingStep !== undefined && row.onboardingStep >= 0
      ? { onboardingStep: row.onboardingStep }
      : {}),
    ...(row.tourDesktopSeen !== undefined
      ? { tourDesktopSeen: flagToBool(row.tourDesktopSeen) }
      : {}),
    ...(row.tourMobileSeen !== undefined ? { tourMobileSeen: flagToBool(row.tourMobileSeen) } : {}),
    ...(row.dashboardLayout !== undefined ? { dashboardLayout: row.dashboardLayout } : {}),
    ...(row.investmentGrouping !== undefined ? { investmentGrouping: row.investmentGrouping } : {}),
    ...(row.stockeventsEnabled !== undefined
      ? { stockeventsEnabled: flagToBool(row.stockeventsEnabled) }
      : {}),
    ...(row.stockeventsTradesToCash !== undefined
      ? { stockeventsTradesToCash: flagToBool(row.stockeventsTradesToCash) }
      : {}),
    ...(row.twrLiquidityAccountIds !== undefined
      ? { twrLiquidityAccountIds: row.twrLiquidityAccountIds }
      : {}),
    ...(row.twrLiquidityAccounts !== undefined
      ? { twrLiquidityAccounts: row.twrLiquidityAccounts }
      : {}),
    ...(row.stockeventsCashMappings !== undefined
      ? { stockeventsCashMappings: row.stockeventsCashMappings }
      : {}),
  }),
  (decoded) => decoded as Schema.Schema.Type<typeof settingsRow>,
)

export type DecodedSettings = Schema.Schema.Type<typeof settingsDecoded>
export type DecodedTwrLiquidityAccount = Schema.Schema.Type<typeof twrLiquidityAccountRow>
export const settingsRowValidator = validator(settingsRowCodec, {
  onExcessProperty: 'ignore',
})
export const settingsDecodedValidator = validator(settingsDecoded, {
  onExcessProperty: 'ignore',
})

/**
 * The shared catalog instrument (#622), decoded like an entity (#620): the
 * bootstrap row names its kind `assetClass` and leaves `market` nullable;
 * the decoded shape — the one the `State`'s `Instrument` derives from —
 * carries `type` (the domain's instrument types) and a `market` string.
 * A kind outside the domain rejects the row at the door instead of being
 * coerced by hand in the projection. The price source (`provider`,
 * `quoteSymbol`) stays optional: no source, no quote to fetch.
 */
const catalogQuote = Schema.Struct({
  id: Schema.optional(Schema.String),
  price: finite,
  currency: nonEmpty,
  quotedAt: nonEmpty,
  previousClose: Schema.optional(Schema.NullOr(finite)),
  changePercent: Schema.optional(Schema.NullOr(finite)),
})
const catalogUserInstrument = Schema.Struct({
  id: nonEmpty,
  instrumentId: Schema.optional(Schema.String),
})
const catalogInstrumentRow = Schema.Struct({
  id: nonEmpty,
  symbol: nonEmpty,
  normalizedSymbol: Schema.optional(nullableString),
  assetClass: Schema.optional(Schema.NullOr(instrumentType)),
  currency: nonEmpty,
  provider: Schema.optional(nullableString),
  quoteSymbol: Schema.optional(nullableString),
  market: Schema.optional(nullableString),
  userInstrument: catalogUserInstrument,
  quotes: Schema.optional(Schema.Array(catalogQuote)),
})
const catalogInstrumentDecoded = Schema.Struct({
  id: nonEmpty,
  symbol: nonEmpty,
  normalizedSymbol: Schema.optional(nullableString),
  type: instrumentType,
  currency: nonEmpty,
  provider: Schema.optional(nullableString),
  quoteSymbol: Schema.optional(nullableString),
  market: Schema.String,
  userInstrument: catalogUserInstrument,
  quotes: Schema.optional(Schema.Array(catalogQuote)),
})
const catalogInstrumentRowCodec = rowCodec(
  catalogInstrumentRow,
  catalogInstrumentDecoded,
  (row) => ({
    id: row.id,
    symbol: row.symbol,
    ...(row.normalizedSymbol !== undefined ? { normalizedSymbol: row.normalizedSymbol } : {}),
    type: row.assetClass ?? 'stock',
    currency: row.currency,
    ...(row.provider !== undefined ? { provider: row.provider } : {}),
    ...(row.quoteSymbol !== undefined ? { quoteSymbol: row.quoteSymbol } : {}),
    market: row.market ?? '',
    userInstrument: row.userInstrument,
    ...(row.quotes !== undefined ? { quotes: row.quotes } : {}),
  }),
  (decoded) => ({
    id: decoded.id,
    symbol: decoded.symbol,
    ...(decoded.normalizedSymbol !== undefined
      ? { normalizedSymbol: decoded.normalizedSymbol }
      : {}),
    assetClass: decoded.type,
    currency: decoded.currency,
    ...(decoded.provider !== undefined ? { provider: decoded.provider } : {}),
    ...(decoded.quoteSymbol !== undefined ? { quoteSymbol: decoded.quoteSymbol } : {}),
    market: decoded.market,
    userInstrument: decoded.userInstrument,
    ...(decoded.quotes !== undefined ? { quotes: decoded.quotes } : {}),
  }),
)

export type DecodedCatalogQuote = Schema.Schema.Type<typeof catalogQuote>
export type DecodedCatalogInstrument = Schema.Schema.Type<typeof catalogInstrumentDecoded>
/** Bootstrap catalog row → decoded instrument, like every other entity's row. */
export const catalogInstrumentRowValidator = validator(catalogInstrumentRowCodec, {
  onExcessProperty: 'ignore',
})
/** Decoded instrument → decoded instrument, for validating what the cache already decoded. */
export const catalogInstrumentDecodedValidator = validator(catalogInstrumentDecoded, {
  onExcessProperty: 'ignore',
})

const baseCommandFields = {
  commandId: nonEmpty,
}

export const createCommandSchema = validator(
  Schema.Struct({
    ...baseCommandFields,
    action: Schema.Literal('create'),
    entityType: entityTypeSchema,
    data: Schema.Record(Schema.String, Schema.Unknown),
    /** Leaves the row alone when another device already created it, by its `NATURAL_KEYS`. */
    onlyIfMissing: Schema.optional(Schema.Boolean),
  }),
)

export const updateCommandSchema = validator(
  Schema.Struct({
    ...baseCommandFields,
    action: Schema.Literal('update'),
    entityType: entityTypeSchema,
    entityId: nonEmpty,
    baseVersion: nonNegativeInt,
    patch: Schema.Record(Schema.String, Schema.Unknown),
  }),
)

export const removeCommandSchema = validator(
  Schema.Struct({
    ...baseCommandFields,
    action: Schema.Literal('remove'),
    entityType: entityTypeSchema,
    entityId: nonEmpty,
    baseVersion: nonNegativeInt,
  }),
)

/**
 * The boolean settings flags, stored as 0/1 columns and carried as booleans
 * in settings patches. One list for every conversion site (pending overlay,
 * projection, replay comparison, repository writes) so a new flag cannot be
 * forgotten in one of them.
 */
export const SETTINGS_BOOLEAN_FIELDS = [
  'onboardingPresented',
  'onboardingDismissed',
  'onboardingCompleted',
  'tourDesktopSeen',
  'tourMobileSeen',
  'stockeventsEnabled',
  'stockeventsTradesToCash',
] as const

export type SettingsBooleanField = (typeof SETTINGS_BOOLEAN_FIELDS)[number]

/** A stored flag (`1`, or a boolean not yet converted) as the boolean it means. */
export function storedSettingsFlag(value: unknown): boolean {
  return value === true || value === 1
}

/** A patch flag as its stored 0/1, or `undefined` when the patch carries no boolean. */
export function settingsFlagToStored(value: unknown): 0 | 1 | undefined {
  return typeof value === 'boolean' ? (value ? 1 : 0) : undefined
}

/**
 * `user_settings` is a per-user singleton: addressed by `userId` alone, so
 * there is no `entityId` to point at. `baseVersion` is the row's `version` as
 * the client last saw it, sent when the client knows one, so a settings write
 * from a device that is behind is a conflict the queue rebases instead of
 * silently overwriting the other device's currency or theme (audit §6.4).
 * Optional because a client that has never seen the row still creates it.
 */
export const settingsUpdateCommandSchema = validator(
  Schema.Struct({
    ...baseCommandFields,
    action: Schema.Literal('settingsUpdate'),
    baseVersion: Schema.optional(nonNegativeInt),
    patch: Schema.Struct({
      onboardingPresented: optionalBoolean,
      onboardingDismissed: optionalBoolean,
      onboardingCompleted: optionalBoolean,
      /** The setup wizard's step to resume at. */
      onboardingStep: Schema.optional(nonNegativeInt),
      /** The guided tour, seen or skipped, on each frame. */
      tourDesktopSeen: optionalBoolean,
      tourMobileSeen: optionalBoolean,
      dashboardLayout: Schema.optional(Schema.NullOr(dashboardLayoutSchema)),
      /** How the cover of Inversión groups its positions. */
      investmentGrouping: Schema.optional(investmentGroupingSchema),
      currency: Schema.optional(nonEmpty),
      locale: optionalText,
      theme: optionalText,
      /** Server `account` ids — replaces the whole TWR liquidity selection. */
      twrLiquidityAccountIds: Schema.optional(Schema.Array(nonEmpty)),
      /** Stock Events "sincronizar nuevos movimientos" flag. */
      stockeventsEnabled: optionalBoolean,
      /** Stock Events: buys/sells move the watchlist cash (`toCash`). */
      stockeventsTradesToCash: optionalBoolean,
      /**
       * Whole Stock Events cash-mapping selection — replaces it. `accountId`
       * is the server `account` id (`null` clears that row's mapping only
       * when paired with an empty `watchlistId`; entries with an empty
       * `watchlistId` remove the mapping).
       */
      stockeventsCashMappings: Schema.optional(
        Schema.Array(
          Schema.Struct({
            accountId: nullableString,
            watchlistId: Schema.String,
          }),
        ),
      ),
    }),
  }),
)

/** No-op command: exercises idempotent replay without touching any table. */
export const noopCommandSchema = validator(
  Schema.Struct({
    ...baseCommandFields,
    action: Schema.Literal('noop'),
  }),
)

const syncCommand = Schema.Union([
  createCommandSchema.schema,
  updateCommandSchema.schema,
  removeCommandSchema.schema,
  settingsUpdateCommandSchema.schema,
  noopCommandSchema.schema,
])

export const syncCommandSchema = validator(syncCommand)

export type SyncCommandInput = Schema.Schema.Type<typeof syncCommand>

/** `POST /api/sync` batches at most 5 commands per request. */
export const syncBatchSchema = validator(
  Schema.Struct({
    commands: Schema.Array(syncCommand).check(Schema.isMinLength(1), Schema.isMaxLength(5)),
  }),
)

export type SyncBatchInput = {
  readonly commands: readonly SyncCommandInput[]
}
