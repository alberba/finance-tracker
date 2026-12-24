// Lo que vale hoy la parte de una cuenta de inversión que no cotiza (#503,
// ADR 0013). Sale del último cierre guardado (o, sin ninguno, de lo que costó) y nunca de
// «lo que queda» al restar la cotización de hoy: así, que suba lo cotizado no
// cambia lo que vale lo demás.
//
// El cierre es un solo importe por cuenta, sin reparto. Se atribuye según lo que
// costó cada cosa que la cuenta tenía en ese momento, y después cada parte suma
// solo sus propios movimientos.

import { round8 } from '../../lib/number'
import type { CloseParts } from '../../lib/wealth-snapshots'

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

export function unquotedValues({
  startingCash,
  close,
  moves,
  unquoted,
}: UnquotedInput): UnquotedValues {
  const { parts } = close
  // What had a price took its own value from the close: the rest shares what is left.
  // What the close does not name came after it, even in the same month, and is worth its cost.
  const costs = valuesAtCost({ startingCash, moves, unquoted }).byInstrument
  const held = new Map(
    [...costOfHeld(moves, close.at)].filter(([id]) => !parts || parts[id] === null),
  )
  const left = Math.max(0, close.value - sum(Object.values(parts ?? {}).map((part) => part ?? 0)))
  const flows = (instrumentId: string | null, counts: (at: number) => boolean) =>
    sum(
      moves
        .filter((move) => move.instrumentId === instrumentId && counts(move.at))
        .map((move) => move.amount),
    )
  const otherCost = Math.max(0, startingCash + flows(null, (at) => at <= close.at))
  const totalCost = sum(held.values()) + otherCost
  // With nothing to go by, the close belongs to whatever was held, in equal parts.
  const shareOf = (id: string) =>
    totalCost > 0 ? (held.get(id) ?? 0) / totalCost : held.has(id) ? 1 / held.size : 0
  const atClose = (id: string) => parts?.[id] ?? left * shareOf(id)

  const valueOf = (instrumentId: string | null, value: number) =>
    Math.max(0, value + flows(instrumentId, (at) => at > close.at))
  const nothingHeld = parts ? !Object.keys(parts).length : !held.size

  return {
    byInstrument: new Map(
      unquoted.map((id) => [
        id,
        parts && !(id in parts) ? (costs.get(id) ?? 0) : valueOf(id, atClose(id)),
      ]),
    ),
    other: valueOf(
      null,
      left * (totalCost > 0 ? otherCost / totalCost : nothingHeld ? 1 : 0) +
        soldUnwritten(moves, close.at, (id) => !unquoted.includes(id)),
    ),
  }
}
