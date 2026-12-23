/**
 * The one Operation module (#623): the only flatten/nest pair for an
 * investment movement's operation ("Operación", GLOSSARY), and the single
 * vocabulary above the repository — `units`/`unitPrice` as numbers.
 *
 * The nested shape is what travels inside the movement command (ADR 0002)
 * and what the bootstrap row carries as `tradeDetail` (plus its currency);
 * the flat shape is what the read model and the `State` hold as the
 * movement's own fields. Nobody else builds either shape by hand: the
 * movement command builder nests, the row decoding flattens, the JSON
 * backup export nests, the demo bootstrap and the provider sync payloads
 * nest. The DB columns (`quantity` text, `unit_price`) never appear here:
 * translating them is the transactions repository's own job, below this
 * module.
 *
 * An incomplete operation (no valid side, or titles/unit price not finite
 * numbers) does not nest: the write omits it and the stored one survives
 * (see `docs/architecture/sync.md`). `fee` is the exception: absent or
 * non-finite nests as zero.
 */

import { isInvestmentSide, type InvestmentSide } from '../scripts/types'

/**
 * How an operation in another currency became the movement's amount (#694).
 * Without it, `unitPrice` and `fee` are in the movement's own currency.
 */
export interface OperationExchange {
  /** The currency `unitPrice` and `fee` are in. */
  currency: string
  /** What one unit of it was worth in the movement's currency. Fixed once saved. */
  rate: number
  /** The amount shown as the main one: the movement's or the operation's own. */
  shownIn: 'base' | 'operation'
}

/** The nested operation: command payload and, with currency, bootstrap `tradeDetail`. */
export interface Operation {
  /** Catalog instrument id (#622): every operation points at one. */
  instrumentId: string
  side: InvestmentSide
  units: number
  unitPrice: number
  fee: number
  exchange?: OperationExchange
}

/** The bootstrap row's nested operation: the operation plus its currency. */
export interface TradeDetail extends Operation {
  currency: string
}

/** The operation as the movement's own flat fields (read model, `State`). */
export interface FlatOperation {
  instrumentId?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  exchange?: OperationExchange
  /** Typed symbol of an old row: a display fallback until linked (#622). */
  symbol?: string | null
}

/** Every flat field an operation contributes to a movement row. */
export const OPERATION_FLAT_FIELDS = [
  'instrumentId',
  'side',
  'units',
  'unitPrice',
  'fee',
  'exchange',
  'symbol',
] as const

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Whether the flat fields carry enough to nest an operation once an
 * instrument is known: a valid side with finite titles and unit price. The
 * instrument itself is resolved separately (it may need creating), so it is
 * not part of completeness.
 */
export function isCompleteOperation(flat: {
  side?: unknown
  units?: unknown
  unitPrice?: unknown
}): flat is FlatOperation & { side: InvestmentSide; units: number; unitPrice: number } {
  return (
    typeof flat.side === 'string' &&
    isInvestmentSide(flat.side) &&
    isFiniteNumber(flat.units) &&
    isFiniteNumber(flat.unitPrice)
  )
}

/** Nests flat fields into the operation; `undefined` while incomplete or instrument-less. */
export function nestOperation(flat: FlatOperation): Operation | undefined {
  if (!isCompleteOperation(flat)) return undefined
  if (typeof flat.instrumentId !== 'string' || flat.instrumentId.length === 0) return undefined
  return {
    instrumentId: flat.instrumentId,
    side: flat.side,
    units: flat.units,
    unitPrice: flat.unitPrice,
    fee: isFiniteNumber(flat.fee) ? flat.fee : 0,
    ...(flat.exchange ? { exchange: flat.exchange } : {}),
  }
}

/** The bootstrap `tradeDetail` of a nested operation. */
export function tradeDetailOf(operation: Operation, currency: string): TradeDetail {
  return { ...operation, currency }
}

/**
 * Flattens a nested operation (command or `tradeDetail` row) into the
 * movement's own fields, carrying only what is present: an absent or
 * partial operation yields `{}` or the present subset, never invented
 * values.
 */
export function flattenOperation(
  operation:
    | {
        instrumentId?: string | null
        side?: string
        units?: number
        unitPrice?: number
        fee?: number
        exchange?: OperationExchange | null
        /** Typed symbol of an old row (#622). */
        symbol?: string | null
        currency?: string | null
      }
    | null
    | undefined,
): FlatOperation {
  if (!operation) return {}
  return {
    ...(typeof operation.instrumentId === 'string' && operation.instrumentId.length > 0
      ? { instrumentId: operation.instrumentId }
      : {}),
    ...(typeof operation.side === 'string' && isInvestmentSide(operation.side)
      ? { side: operation.side }
      : {}),
    ...(typeof operation.units === 'number' ? { units: operation.units } : {}),
    ...(typeof operation.unitPrice === 'number' ? { unitPrice: operation.unitPrice } : {}),
    ...(typeof operation.fee === 'number' ? { fee: operation.fee } : {}),
    ...(operation.exchange ? { exchange: operation.exchange } : {}),
    ...(typeof operation.symbol === 'string' && operation.symbol.length > 0
      ? { symbol: operation.symbol }
      : {}),
  }
}
