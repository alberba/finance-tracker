// Lo que vale hoy la parte de una cuenta de inversión que no cotiza (#503,
// ADR 0013). Sale del último cierre guardado (o del saldo inicial) y nunca de
// «lo que queda» al restar la cotización de hoy: así, que suba lo cotizado no
// cambia lo que vale lo demás.
//
// El cierre es un solo importe por cuenta, sin reparto. Se atribuye según lo que
// costó cada cosa que la cuenta tenía en ese momento, y después cada parte suma
// solo sus propios movimientos.

import { round8 } from '../../lib/number'

/** An investment movement as the account's money sees it. */
export interface AccountMove {
  /** The instrument it moves units of; null when it forms no position. */
  instrumentId: string | null
  /** The month end it counts from (`monthEnd`). */
  at: number
  /** Units in (positive) or out (negative). */
  units: number
  /** What the units bought cost; 0 for a sale. */
  cost: number
  /** What the account's value moved by. */
  amount: number
}

export interface UnquotedInput {
  /** What the account began with and no position explains. */
  startingCash: number
  /** The latest saved close, or the opening balance. */
  close: { at: number; value: number }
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

export const sum = (values: Iterable<number>) =>
  [...values].reduce((total, value) => total + value, 0)

export function unquotedValues({
  startingCash,
  close,
  moves,
  unquoted,
}: UnquotedInput): UnquotedValues {
  const held = costOfHeld(moves, close.at)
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

  const valueOf = (instrumentId: string | null, share: number) =>
    Math.max(0, close.value * share + flows(instrumentId, (at) => at > close.at))

  return {
    byInstrument: new Map(unquoted.map((id) => [id, valueOf(id, shareOf(id))])),
    other: valueOf(null, totalCost > 0 ? otherCost / totalCost : held.size ? 0 : 1),
  }
}
