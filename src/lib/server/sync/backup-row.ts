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
import { inferInstrumentType, marketKeyFor } from '../../../domain/investment/symbol-matching'
import { isInvestmentSide, type InstrumentType } from '../../../scripts/types'
import { nestOperation } from '../../operation'
import type { ReadModelEntityType } from './command-schemas'

export type BackupRow = Record<string, unknown>

/**
 * Every key of `T`, optional ones included, must be present (its value may
 * be `undefined`): a decoder that forgets a field of its repository's create
 * input does not compile.
 */
export type AllFields<T> = { [K in keyof Required<T>]: T[K] }

/**
 * What a decoder needs from the import in progress. The import gives every
 * row a new id, so a reference in the backup names the old id of a row
 * imported earlier in the same backup (collections go in registry order).
 */
export interface BackupRefs {
  /** The new id of a required reference; `undefined` when absent or not imported. */
  id(entityType: ReadModelEntityType, oldId: unknown): string | undefined
  /** A nullable reference: `null` when the row carries none, `undefined` when it names a row that did not import. */
  optionalId(entityType: ReadModelEntityType, oldId: unknown): string | null | undefined
  /** Exported catalog id → catalog id in this deployment (#622), filled from the backup's `instruments`. */
  instruments: Map<string, string>
  /** Counts a nested child (an allocation, a balance) under its own key. */
  imported(key: string): void
  skipped(key: string): void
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

export function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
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
        currency: optionalString(value.currency) ?? 'EUR',
      })
      instrumentId = created.id
      if (exportedId) refs.instruments.set(exportedId, instrumentId)
    }
    if (!instrumentId) return null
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
      }) ?? null
    )
  })
}
