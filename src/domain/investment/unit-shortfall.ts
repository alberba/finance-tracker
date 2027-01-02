import Decimal from 'decimal.js'

import type { Transaction } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'

// Vender títulos que no constan: antes de guardar un cambio se compara, día a
// día, lo que quedaría de cada posición (cuenta de inversión e instrumento). Los
// importadores no pasan por aquí: traen lo que dice su proveedor.

/** What a movement says of a position. */
export type UnitTrade = Pick<
  Transaction,
  'id' | 'type' | 'date' | 'side' | 'units' | 'instrumentId' | 'destinationAccountId'
>

/** The first day on which a change leaves more units sold than held. */
export interface UnitShortfall {
  accountId: string
  instrumentId: string
  /** ISO day. */
  date: string
  missing: number
  /** Held that day for the sale being saved; null when the uncovered sale is another one. */
  held: number | null
  /** The year of the position's first operation, for the opening that would explain them. */
  firstYear: number
}

const unitsOf = ({ side, units }: UnitTrade): Decimal =>
  new Decimal(units ?? 0).times(side === 'sell' ? -1 : 1)

/** What is held at the end of each of these days; an opening counts from the start. */
function heldByDay(trades: readonly UnitTrade[], days: readonly string[]): Decimal[] {
  const moved = new Map<string, Decimal>()
  let held = new Decimal(0)
  for (const trade of trades) {
    if (trade.side === 'opening') held = held.plus(unitsOf(trade))
    else moved.set(trade.date, unitsOf(trade).plus(moved.get(trade.date) ?? 0))
  }
  return days.map((day) => {
    held = held.plus(moved.get(day) ?? 0)
    return held
  })
}

const movesUnits = (trade: UnitTrade): boolean =>
  isTrade(trade.type) && Boolean(trade.side && trade.instrumentId) && Number(trade.units) > 0

/** What a position holds at the end of a day: what «Vender todo» sells. */
export function unitsHeldOn(
  movements: readonly UnitTrade[],
  position: { accountId: string; instrumentId: string },
  date: string,
): number {
  const trades = movements.filter(
    (trade) =>
      movesUnits(trade) &&
      trade.destinationAccountId === position.accountId &&
      trade.instrumentId === position.instrumentId &&
      (trade.side === 'opening' || trade.date <= date),
  )
  const days = [...new Set(trades.map((trade) => trade.date))].toSorted()
  return Decimal.max(0, heldByDay(trades, days).at(-1) ?? 0).toNumber()
}

/**
 * The first sale that taking `removed` out of the movements and putting `added` in
 * would leave without units; null when none is left worse than it was.
 */
export function unitShortfall(
  movements: readonly UnitTrade[],
  { removed = [], added = [] }: { removed?: readonly UnitTrade[]; added?: readonly UnitTrade[] },
): UnitShortfall | null {
  const removedIds = new Set(removed.map(({ id }) => id))
  const positionOf = (trade: UnitTrade) => `${trade.destinationAccountId}|${trade.instrumentId}`
  const touched = new Set([...removed, ...added].filter(movesUnits).map(positionOf))
  const shortfalls = [...touched].flatMap((position) => {
    const inPosition = (trade: UnitTrade) => movesUnits(trade) && positionOf(trade) === position
    const before = movements.filter(inPosition)
    const saved = added.filter(inPosition)
    const after = [...before.filter(({ id }) => !removedIds.has(id)), ...saved]
    const days = [...new Set([...before, ...after].map(({ date }) => date))].toSorted()
    const heldBefore = heldByDay(before, days)
    const heldAfter = heldByDay(after, days)
    const index = heldAfter.findIndex((held, day) => held.lt(0) && held.lt(heldBefore[day]))
    if (index < 0) return []
    const own = saved.filter(({ side, date }) => side === 'sell' && date === days[index])
    return [
      {
        accountId: String([...before, ...saved][0].destinationAccountId),
        instrumentId: String([...before, ...saved][0].instrumentId),
        date: days[index],
        missing: heldAfter[index].negated().toNumber(),
        held: own.length
          ? Decimal.max(
              0,
              own.reduce((held, sale) => held.minus(unitsOf(sale)), heldAfter[index]),
            ).toNumber()
          : null,
        firstYear: Number(days[0].slice(0, 4)),
      },
    ]
  })
  return shortfalls.toSorted((a, b) => a.date.localeCompare(b.date))[0] ?? null
}
