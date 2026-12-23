// Lo que vale hoy la parte de una cuenta de inversión que no cotiza (#503,
// ADR 0013). Sale del último cierre guardado (o del saldo inicial del año) y
// nunca de «lo que queda» al restar la cotización de hoy: así, que suba lo
// cotizado no cambia lo que vale lo demás.
//
// El cierre es un solo importe por cuenta, sin reparto. Se atribuye según lo que
// costó cada cosa que la cuenta tenía en ese momento, y después cada parte suma
// solo sus propios movimientos.

/** An investment movement as the account's money sees it. */
export interface AccountMove {
  /** The instrument it moves units of; null when it forms no position. */
  instrumentId: string | null
  /** Month of the year it counts in; 0 when what it brought was already there when the year began. */
  month: number
  /** Units in (positive) or out (negative). */
  units: number
  /** What the units bought cost; 0 for a sale. */
  cost: number
  /** What the account's value moved by. */
  amount: number
}

export interface UnquotedInput {
  openingBalance: number
  /** The latest saved close of the year; month 0 and the opening balance when there is none. */
  close: { month: number; value: number }
  moves: readonly AccountMove[]
  /** The instruments still held that have no quote. */
  unquoted: readonly string[]
}

export interface UnquotedValues {
  byInstrument: Map<string, number>
  /** What the account holds with no instrument. */
  other: number
}

/** Average cost of the units still held once every move up to `month` has happened. */
function costOfHeld(moves: readonly AccountMove[], month: number): Map<string, number> {
  const totals = new Map<string, { units: number; bought: number; cost: number }>()
  for (const move of moves) {
    if (move.instrumentId === null || move.month > month) continue
    const total = totals.get(move.instrumentId) ?? { units: 0, bought: 0, cost: 0 }
    totals.set(move.instrumentId, total)
    total.units += move.units
    if (move.units > 0) {
      total.bought += move.units
      total.cost += move.cost
    }
  }
  return new Map(
    [...totals]
      .filter(([, { units, bought }]) => bought > 0 && units > 1e-8)
      .map(([id, { units, bought, cost }]) => [id, (cost / bought) * units]),
  )
}

const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0)

export function unquotedValues({
  openingBalance,
  close,
  moves,
  unquoted,
}: UnquotedInput): UnquotedValues {
  const held = costOfHeld(moves, close.month)
  const flows = (instrumentId: string | null, from: number, to: number) =>
    sum(
      moves
        .filter(
          (move) => move.instrumentId === instrumentId && move.month > from && move.month <= to,
        )
        .map((move) => move.amount),
    )
  // The opening balance already includes what the account held when the year
  // began: only the rest of it is money with no instrument.
  const otherCost = Math.max(
    0,
    Math.max(0, openingBalance - sum(costOfHeld(moves, 0).values())) + flows(null, 0, close.month),
  )
  const totalCost = sum(held.values()) + otherCost
  // With nothing to go by, the close belongs to whatever was held, in equal parts.
  const shareOf = (id: string) =>
    totalCost > 0 ? (held.get(id) ?? 0) / totalCost : held.has(id) ? 1 / held.size : 0

  const valueOf = (instrumentId: string | null, share: number) =>
    Math.max(0, close.value * share + flows(instrumentId, close.month, 12))

  return {
    byInstrument: new Map(unquoted.map((id) => [id, valueOf(id, shareOf(id))])),
    other: valueOf(null, totalCost > 0 ? otherCost / totalCost : held.size ? 0 : 1),
  }
}
