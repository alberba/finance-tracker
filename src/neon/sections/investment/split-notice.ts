import type { InstrumentCloses } from '../../../domain/investment/month-end-prices'
import { splitsToReview, type AccountPosition } from '../../../domain/investment/positions'
import { formatDayMonth, formatShortDate } from '../../../lib/format'
import type { State } from '../../../scripts/types'

/** What a detail says of an instrument that was split while it was held. */
export interface SplitNotice {
  instrumentId: string
  /** ISO day of the last split: what «Revisado» leaves reviewed. */
  day: string
  /** «Tuvo un split 10:1 el 16 nov. Revisa tus títulos.» */
  text: string
  /** One line per split, on demand: «16 nov: cada título de antes son 10 ahora.» */
  changes: string[]
}

type Ratio = [after: string, before: string]

function ratioOf(series: InstrumentCloses, day: string): Ratio | null {
  const [after, before] = series.splitRatios?.[day]?.replaceAll('.', ',').split(':') ?? []
  return after && before ? [after, before] : null
}

const amount = (figure: string) => Number(figure.replace(',', '.'))

/** «split 10:1», «contrasplit 1:10»; without its ratio, «split». */
function splitName(ratio: Ratio | null): string {
  if (!ratio) return 'split'
  const [after, before] = ratio
  return `${amount(after) < amount(before) ? 'contrasplit' : 'split'} ${after}:${before}`
}

function changeLine([after, before]: Ratio, on: string): string {
  const held = before === '1' ? 'cada título' : `cada ${before} títulos`
  return `${on}: ${held} de antes son ${after} ahora.`
}

/**
 * The notice of the open detail, from what it holds: its last split not reviewed yet, by the
 * same rule as the month's close. One instrument at a time, the last one split first; with
 * several held, the sentence names it. Null when none is known to have split.
 */
export function splitNotice(
  state: Pick<State, 'transactions' | 'instruments'>,
  positions: ReadonlyArray<Pick<AccountPosition, 'accountId' | 'instrumentId' | 'symbol'>>,
  closes: Readonly<Record<string, InstrumentCloses>>,
  today: string,
): SplitNotice | null {
  const pending = positions.flatMap(({ accountId, instrumentId, symbol }) => {
    const instrument = state.instruments.find(({ id }) => id === instrumentId)
    const series = closes[instrumentId]
    if (!instrument?.provider || !series) return []
    const trades = state.transactions.filter(
      (tx) => tx.instrumentId === instrumentId && tx.destinationAccountId === accountId,
    )
    const days = splitsToReview(trades, series.splits, instrument.reviewedSplit)
    return days.length ? [{ instrumentId, symbol, series, days, last: days.at(-1)! }] : []
  })
  // The same instrument in two accounts: the one held for longer has every split of the other.
  const [first] = pending.toSorted(
    (a, b) => b.last.localeCompare(a.last) || b.days.length - a.days.length,
  )
  if (!first) return null

  const { instrumentId, symbol, series, days, last } = first
  const dayText = (day: string) =>
    day.slice(0, 4) === today.slice(0, 4) ? formatDayMonth(day) : formatShortDate(day)
  const name = splitName(ratioOf(series, last))
  const several = new Set(positions.map((position) => position.instrumentId)).size > 1
  const what =
    days.length === 1
      ? `un ${name} el ${dayText(last)}`
      : `${days.length} splits, el último ${name.replace(/^split /, '')} el ${dayText(last)}`
  return {
    instrumentId,
    day: last,
    text: `${several ? `${symbol} tuvo` : 'Tuvo'} ${what}. Revisa tus títulos.`,
    changes: days.flatMap((day) => {
      const ratio = ratioOf(series, day)
      return ratio ? [changeLine(ratio, dayText(day))] : []
    }),
  }
}
