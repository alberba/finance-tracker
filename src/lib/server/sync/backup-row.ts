/**
 * Decoding a row of the JSON backup (#630). A backup row is untrusted input
 * (an old export, a hand-edited file), unlike a validated sync command, so
 * every field is coerced here. Each registry entry declares its own decoder
 * (`backup.decode` in `entity-registry.ts`), the inverse of its
 * `projectExportRow`; this module holds what they share: the coercions, the
 * references the import remaps, and the operation of an investment movement.
 */

import { Effect } from 'effect'

import type { Database, DatabaseError } from '../../../db/database'
import * as marketRepository from '../../../db/repositories/market'
import type { MovementOperationInput } from '../../../db/repositories/transactions'
import {
  inferInstrumentType,
  marketKeyFor,
  normalizeSymbol,
} from '../../../domain/investment/symbol-matching'
import { isInvestmentSide, type InstrumentType } from '../../../scripts/types'
import { isValidISODate } from '../../../scripts/utils'
import { nestOperation } from '../../operation'
import {
  entityRowValidators,
  operationExchangeSchema,
  readOnlyEntityRowValidators,
  type ReadModelEntityType,
} from './command-schemas'

export type BackupRow = Record<string, unknown>

/**
 * Every key of `T`, optional ones included, must be present (its value may
 * be `undefined`): a decoder that forgets a field of its repository's create
 * input does not compile.
 */
export type AllFields<T> = { [K in keyof Required<T>]: T[K] }

/**
 * What a decoder needs from the import in progress. An imported row may get
 * a new id, so a reference in the backup names the old id of a row
 * imported earlier in the same backup (collections go in registry order).
 */
export interface BackupRefs {
  /** The id here of a required reference; `undefined` when absent or not imported. */
  id(entityType: ReadModelEntityType, oldId: unknown): string | undefined
  /** A nullable reference: `null` when the row carries none, `undefined` when it names a row that did not import. */
  optionalId(entityType: ReadModelEntityType, oldId: unknown): string | null | undefined
  /** The year the backup was made in: its opening balances were read as of its January 1st. */
  year: number
  /** Exported catalog id → catalog id in this deployment (#622), filled from the backup's `instruments`. */
  instruments: Map<string, string>
  /** Counts a nested child (an allocation, a balance) under its own key. */
  imported(key: string): void
  skipped(key: string): void
}

const rowValidators = { ...entityRowValidators, ...readOnlyEntityRowValidators }

/**
 * Whether the bootstrap could read the row a decoded backup row would become.
 * One unreadable row leaves the whole account unable to load on any device,
 * so the import skips it instead of writing it. Its id is not decided yet.
 */
export function isReadableRow(entityType: ReadModelEntityType, input: object): boolean {
  return parseRow(entityType, input).success
}

function parseRow(entityType: ReadModelEntityType, input: object) {
  const { operation, ...fields } = input as BackupRow
  return rowValidators[entityType].safeParse({ ...fields, tradeDetail: operation, id: 'new' })
}

/** The field that stops a row from being used, when it is known: one of its values, or one of what it decodes to. */
export function faultyField(
  entityType: ReadModelEntityType,
  row: BackupRow,
  input: unknown,
): string | undefined {
  const unusable = unusableField(row)
  if (unusable || !isObject(input)) return unusable
  const parsed = parseRow(entityType, input)
  // The validator only says where in its message: «at ["kind"]».
  return parsed.success ? undefined : /at \["(\w+)"\]/.exec(parsed.issues[0].message)?.[1]
}

type DecodeEffect<A> = Effect.Effect<A, DatabaseError, Database>

export function asRows(value: unknown): BackupRow[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((item): item is BackupRow => Boolean(item) && typeof item === 'object')
}

export function isObject(value: unknown): value is BackupRow {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const NUMBER_FIELDS = [
  'amount',
  'openingBalance',
  'openingYear',
  'balance',
  'syncedAmount',
  'targetAmount',
  'monthlyAmount',
  'portfolioValue',
  'flow',
  'units',
  'unitPrice',
  'fee',
  'year',
  'month',
  'targetYear',
  'targetMonth',
]
const DATE_FIELDS = [
  'date',
  'startDate',
  'endDate',
  'nextChargeDate',
  'subscriptionChargeDate',
  'lastExecutionDate',
  'nextRunDate',
  'dueDate',
  'portfolioDate',
  'snapshotDate',
  'contributionDate',
]
const NESTED_LISTS = ['allocations', 'balances']

/**
 * Whether every figure a row carries is a number and every date is on the
 * calendar: decoding would turn `"40"` into 0 and keep `2026-13-45`. An absent
 * or empty field passes, as old backups leave the optional ones out. Not for
 * the read-only integration rows, whose decimals travel as text.
 */
export function hasUsableValues(row: BackupRow): boolean {
  return (
    unusableField(row) === undefined && (!isObject(row.operation) || hasUsableValues(row.operation))
  )
}

function unusableField(row: BackupRow): string | undefined {
  const given = (field: string) => row[field] !== undefined && row[field] !== null
  return (
    NUMBER_FIELDS.find((field) => given(field) && !Number.isFinite(row[field])) ??
    DATE_FIELDS.find(
      (field) =>
        given(field) && row[field] !== '' && !isValidISODate(String(row[field]).slice(0, 10)),
    ) ??
    NESTED_LISTS.find((field) => given(field) && !Array.isArray(row[field]))
  )
}

export function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** When a row was created; undefined when that is not a date or is still to come. */
export function pastInstant(value: unknown): string | undefined {
  if (typeof value !== 'string' || !isValidISODate(value.slice(0, 10))) return undefined
  const time = Date.parse(value)
  return time <= Date.now() ? new Date(time).toISOString() : undefined
}

export function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' ? value : fallback
}

export function stringOr(value: unknown, fallback: string): string {
  return String(value ?? fallback)
}

/** Flags travel as `0`/`1` from the database or as booleans. */
export function isFlagSet(value: unknown): boolean {
  return value === 1 || value === true
}

const INSTRUMENT_TYPES: readonly InstrumentType[] = ['stock', 'etf', 'fund', 'crypto']

export function instrumentTypeOf(row: BackupRow): InstrumentType | undefined {
  const candidate = row.assetClass ?? row.type
  if (typeof candidate === 'string' && (INSTRUMENT_TYPES as readonly string[]).includes(candidate))
    return candidate as InstrumentType
  return typeof row.symbol === 'string' ? inferInstrumentType(row.symbol) : undefined
}

/**
 * The unique catalog instrument a saved symbol names (#654): exact visible
 * symbol first, then the provider ticker (`quoteSymbol`) when the visible
 * symbol has no match. Several instruments sharing the symbol in different
 * markets are ambiguous and resolve to nothing — never guessed.
 */
export function uniqueCatalogInstrumentForSymbol(
  symbol: string,
  instruments: readonly { id: string; symbol: string; quoteSymbol?: string | null }[],
): string | undefined {
  const wanted = normalizeSymbol(symbol)
  if (!wanted) return undefined
  const bySymbol = instruments.filter((instrument) => normalizeSymbol(instrument.symbol) === wanted)
  if (bySymbol.length === 1) return bySymbol[0].id
  if (bySymbol.length > 1) return undefined
  const byQuote = instruments.filter(
    (instrument) =>
      typeof instrument.quoteSymbol === 'string' &&
      normalizeSymbol(instrument.quoteSymbol) === wanted,
  )
  return byQuote.length === 1 ? byQuote[0].id : undefined
}

/**
 * The instrument a backup template row references (#654). A current backup
 * carries the exported catalog id (remapped through `refs.instruments` or an
 * existing catalog row); an older symbol-only template resolves a unique
 * catalog match without creating an instrument. No match means the row is
 * skipped, never invented.
 */
export function decodeBackupInstrumentId(
  row: BackupRow,
  refs: BackupRefs,
): DecodeEffect<string | null> {
  return Effect.gen(function* () {
    const exportedId = optionalString(row.instrumentId)
    if (exportedId) {
      const mapped = refs.instruments.get(exportedId)
      if (mapped) return mapped
      const existing = yield* marketRepository.getInstrument(exportedId)
      if (existing) return existing.id
    }
    const symbol = optionalString(row.symbol)
    if (!symbol) return null
    const instruments = yield* marketRepository.listInstruments()
    return uniqueCatalogInstrumentForSymbol(symbol, instruments) ?? null
  })
}

/**
 * The exported operation of an investment movement. Its `instrumentId`
 * points at the catalog row the export carried in `instruments` (remapped
 * in `refs.instruments`); a symbol-only operation from an older backup
 * finds-or-creates its instrument by (symbol, market), as a typed symbol
 * does (#622). No instrument, no operation.
 */
export function decodeBackupOperation(
  value: unknown,
  refs: BackupRefs,
): DecodeEffect<MovementOperationInput | null> {
  return Effect.gen(function* () {
    if (!isObject(value) || typeof value.side !== 'string') {
      return null
    }
    const exportedId = typeof value.instrumentId === 'string' ? value.instrumentId : undefined
    let instrumentId = exportedId ? refs.instruments.get(exportedId) : undefined
    if (!instrumentId && exportedId) {
      instrumentId = (yield* marketRepository.getInstrument(exportedId))?.id
    }
    const symbol = optionalString(value.symbol)
    if (!instrumentId && symbol) {
      const type = instrumentTypeOf(value)
      const created = yield* marketRepository.findOrCreateInstrument({
        symbol,
        market: marketKeyFor(optionalString(value.market), type),
        type,
        provider: optionalString(value.provider),
        quoteSymbol: optionalString(value.quoteSymbol),
        currency: optionalString(value.currency) || 'EUR',
      })
      instrumentId = created.id
      if (exportedId) refs.instruments.set(exportedId, instrumentId)
    }
    if (!instrumentId) return null
    const exchange = operationExchangeSchema.safeParse(value.exchange)
    // The imported operation nests through the Operation module (#623): an
    // unknown side nests to nothing here, but the import route rejects the
    // whole backup for it before writing anything.
    return (
      nestOperation({
        instrumentId,
        side: isInvestmentSide(value.side) ? value.side : undefined,
        units: optionalNumber(value.units) ?? 0,
        unitPrice: optionalNumber(value.unitPrice) ?? 0,
        fee: optionalNumber(value.fee) ?? 0,
        // The import route has already refused a backup with an invalid one.
        exchange: exchange.success ? exchange.data : undefined,
      }) ?? null
    )
  })
}
