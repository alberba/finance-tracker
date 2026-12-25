// Lo que vale hoy la parte de una cuenta de inversión que no cotiza (#503,
// ADR 0013). Sale del último cierre guardado (o, sin ninguno, de lo que costó) y nunca de
// «lo que queda» al restar la cotización de hoy: así, que suba lo cotizado no
// cambia lo que vale lo demás.
//
// El cierre es un importe por cuenta y, desde que se guarda, lo que valía cada cosa
// que tenía (`CloseParts`). Lo que no tiene valor propio se reparte el resto según lo que
// costó, y después cada parte suma solo sus propios movimientos.

import { round8 } from '../../lib/number'
import type { CloseParts } from '../../lib/wealth-snapshots'
import { ACCOUNT_START } from './account-ledger'

/** An investment movement as the account's money sees it. */
export interface AccountMove {
  /** The instrument it moves units of; null when it forms no position. */
  instrumentId: string | null
  /** ISO day; empty for what the account began with. */
  date: string
  /** The month end it counts from (`monthEnd`). */
  at: number
  /** Units in (positive) or out (negative). */
  units: number
  /** What the units bought cost; 0 for a sale. */
  cost: number
  /** What the account's value moved by; for what it began with, its part of the opening balance. */
  amount: number
}

export interface UnquotedInput {
  /** What the account began with and no position explains. */
  startingCash: number
  /** The latest saved close. */
  close: { at: number; value: number; parts?: CloseParts }
  moves: readonly AccountMove[]
  /** The instruments still held that have no quote. */
  unquoted: readonly string[]
}

export interface UnquotedValues {
  byInstrument: Map<string, number>
  /** What the account holds with no instrument. */
  other: number
}

/** The units held of something and what they cost. */
export interface HeldCost {
  units: number
  cost: number
}

/**
 * What is held after an operation of `units` (negative for a sale). A sale takes
 * its part of the cost with it, so the average of what is left stays the same.
 * Units sold before they were written down keep no cost of the ones that cover them.
 */
export function afterTrade(held: HeldCost, units: number, cost: number): HeldCost {
  const left = held.units + units
  if (round8(left) <= 0) return { units: left, cost: 0 }
  if (units < 0) return { units: left, cost: (held.cost * left) / held.units }
  return { units: left, cost: held.units < 0 ? (cost * left) / units : held.cost + cost }
}

/**
 * Cost of the units still held once every move up to `at` has happened.
 * `moves` come in the order they happened.
 */
export function costOfHeld(moves: readonly AccountMove[], at: number): Map<string, number> {
  const held = new Map<string, HeldCost>()
  for (const { instrumentId, at: moment, units, cost } of moves) {
    if (instrumentId === null || moment > at) continue
    held.set(instrumentId, afterTrade(held.get(instrumentId) ?? { units: 0, cost: 0 }, units, cost))
  }
  return new Map(
    [...held].filter(([, { units }]) => round8(units) > 0).map(([id, { cost }]) => [id, cost]),
  )
}

/**
 * What is left of what went in when nothing has been closed. Units that were
 * written down leave at their average cost, so what they earned is not taken out of the
 * rest; those that never were come out of the money with no instrument, at what they were
 * sold for, and may leave it below zero.
 */
export function valuesAtCost({
  moves,
  startingCash,
  unquoted,
}: Omit<UnquotedInput, 'close'>): UnquotedValues {
  const held = new Map<string, HeldCost>()
  let other = startingCash
  for (const { instrumentId, units, amount } of moves) {
    if (instrumentId === null) {
      other += amount
      continue
    }
    const before = held.get(instrumentId) ?? { units: 0, cost: 0 }
    const after = afterTrade(before, units, amount)
    held.set(instrumentId, after)
    if (units >= 0) other += amount - (after.cost - before.cost)
    else other += (amount * Math.max(0, -units - Math.max(0, before.units))) / -units
  }
  const byInstrument = new Map(unquoted.map((id) => [id, held.get(id)?.cost ?? 0]))
  // A purchase of what an earlier year had sold too much of leaves no position: its money stays.
  const left = sum([...held.values()].map(({ cost }) => cost)) - sum(byInstrument.values())
  return { byInstrument, other: other + left }
}

/**
 * What was paid, after `since`, for units sold that nobody had written down: they were in
 * the money with no instrument, so it goes out of there. Negative or 0. A purchase that
 * covers them takes its part back, and one of the same day was there before the sale.
 */
export function soldUnwritten(
  moves: readonly AccountMove[],
  since: number,
  counts: (instrumentId: string) => boolean,
): number {
  const held = new Map<string, number>()
  const paid = new Map<string, number>()
  const ordered = moves.toSorted(
    (a, b) => a.date.localeCompare(b.date) || Number(a.units < 0) - Number(b.units < 0),
  )
  for (const { instrumentId, at, units, amount } of ordered) {
    if (instrumentId === null || !counts(instrumentId)) continue
    const before = held.get(instrumentId) ?? 0
    const after = before + units
    held.set(instrumentId, after)
    const uncovered = Math.abs(Math.min(0, after) - Math.min(0, before))
    if (at > since && uncovered > 0)
      paid.set(instrumentId, (paid.get(instrumentId) ?? 0) + (amount * uncovered) / Math.abs(units))
  }
  return sum([...paid.values()].map((net) => Math.min(0, net)))
}

export const sum = (values: Iterable<number>) =>
  [...values].reduce((total, value) => total + value, 0)

/**
 * What the close kept, once its movements went over to another instrument: when it names just
 * one with no movements and just one it held has no name, the second takes the part of the first.
 */
function renamedParts(
  parts: CloseParts,
  moves: readonly AccountMove[],
  heldAtClose: ReadonlyMap<string, number>,
): CloseParts {
  const moved = new Set(moves.map(({ instrumentId }) => instrumentId))
  const gone = Object.keys(parts.holdings).filter((id) => !moved.has(id))
  const unnamed = [...heldAtClose.keys()].filter((id) => !(id in parts.holdings))
  if (gone.length !== 1 || unnamed.length !== 1) return parts
  const { [gone[0]]: value, ...holdings } = parts.holdings
  return { ...parts, holdings: { ...holdings, [unnamed[0]]: value } }
}

export function unquotedValues({
  startingCash,
  close,
  moves,
  unquoted,
}: UnquotedInput): UnquotedValues {
  const heldAtClose = costOfHeld(moves, close.at)
  const parts = close.parts && renamedParts(close.parts, moves, heldAtClose)
  const partOf = (id: string) => parts?.holdings[id] ?? null
  const before = costOfHeld(moves, close.at - 1)
  // What the close does not name came after it, even in the same month, and is worth its cost;
  // unless an earlier month already had it: then it was written down later, or renamed.
  const later = (id: string) => parts !== undefined && !(id in parts.holdings) && !before.has(id)
  const costs = valuesAtCost({ startingCash, moves, unquoted }).byInstrument
  // What had a value keeps it: the rest is shared between what had none.
  const held = new Map([...heldAtClose].filter(([id]) => !later(id) && partOf(id) === null))
  // What was written down later was in the close with no name: nobody knows how much of the
  // money with no instrument it was.
  const unnamed = parts !== undefined && [...held.keys()].some((id) => !(id in parts.holdings))
  const other = unnamed && parts.other !== undefined ? null : parts?.other
  const difference =
    close.value - sum(Object.values(parts?.holdings ?? {}).map((part) => part ?? 0)) - (other ?? 0)
  const left = parts ? Math.max(0, difference) : difference
  const flows = (instrumentId: string | null, counts: (at: number) => boolean) =>
    sum(
      moves
        .filter((move) => move.instrumentId === instrumentId && counts(move.at))
        .map((move) => move.amount),
    )
  const uninstrumentedCost = Math.max(0, startingCash + flows(null, (at) => at <= close.at))
  const otherCost = parts && other !== null ? 0 : uninstrumentedCost
  const totalCost = sum(held.values()) + otherCost
  // With nothing to go by, the close belongs to whatever was held, in equal parts.
  const shareOf = (id: string) =>
    totalCost > 0 ? (held.get(id) ?? 0) / totalCost : held.has(id) ? 1 / held.size : 0

  const otherAtClose = (): number => {
    if (totalCost > 0) return other ?? (left * otherCost) / totalCost
    if (held.size) return other ?? 0
    // Nothing without a value to take the difference: it is money with no instrument, if there was any.
    if (!parts) return left
    const hadOther = other !== undefined || !Object.keys(parts.holdings).length
    return hadOther ? Math.max(0, (other ?? 0) + difference) : 0
  }
  // An opening written down after the close was in its money with no instrument: only what was
  // put in without one stays there, and the rest is what the account began with.
  const started = new Map(
    [...costOfHeld(moves, ACCOUNT_START)].filter(([id]) => heldAtClose.has(id)),
  )
  const startCost = sum(started.values())
  const otherValue = otherAtClose()
  const openedLater =
    parts && !parts.opened && typeof other === 'number' && started.size
      ? Math.max(0, otherValue - uninstrumentedCost)
      : 0
  const openedValue = (id: string) => {
    const cost = started.get(id)
    if (cost === undefined) return 0
    return openedLater * (startCost > 0 ? cost / startCost : 1 / started.size)
  }
  const valueOf = (instrumentId: string | null, value: number) =>
    Math.max(0, value + flows(instrumentId, (at) => at > close.at))

  return {
    byInstrument: new Map(
      unquoted.map((id) => [
        id,
        later(id)
          ? (costs.get(id) ?? 0)
          : valueOf(id, (partOf(id) ?? left * shareOf(id)) + openedValue(id)),
      ]),
    ),
    other: valueOf(
      null,
      otherValue -
        openedLater +
        soldUnwritten(moves, close.at, (id) => !unquoted.includes(id) || later(id)),
    ),
  }
}
