import type { InstrumentCloses } from '../../../domain/investment/month-end-prices'
import { splitsToReview, type AccountPosition } from '../../../domain/investment/positions'
import { formatDayMonth, formatShortDate } from '../../../lib/format'
import type { Instrument, State } from '../../../scripts/types'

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

const LIST = new Intl.ListFormat('es')

/**
 * The notice of the open detail, from what it holds: its last split not reviewed yet, by the
 * same rule as the month's close. One instrument at a time, the last one split first; with
 * several held, the sentence names it. «Revisado» counts for the instrument in every account, so
 * the notice speaks for all those with a split to review, and names them when there are several.
 * Null when none of what is open is known to have split.
 */
export function splitNotice(
  state: Pick<State, 'accounts' | 'transactions' | 'instruments'>,
  positions: ReadonlyArray<Pick<AccountPosition, 'accountId' | 'instrumentId' | 'symbol'>>,
  closes: Readonly<Record<string, InstrumentCloses>>,
  today: string,
): SplitNotice | null {
  const daysIn = (accountId: string, { id, reviewedSplit }: Instrument): string[] =>
    splitsToReview(
      state.transactions.filter(
        (tx) => tx.instrumentId === id && tx.destinationAccountId === accountId,
      ),
      closes[id]?.splits,
      reviewedSplit,
    )
  const pending = positions.flatMap(({ accountId, instrumentId, symbol }) => {
    const instrument = state.instruments.find(({ id }) => id === instrumentId)
    const last = instrument?.provider ? daysIn(accountId, instrument).at(-1) : undefined
    return instrument && last ? [{ instrument, symbol, last }] : []
  })
  const [first] = pending.toSorted((a, b) => b.last.localeCompare(a.last))
  if (!first) return null

  const { instrument, symbol, last } = first
  const series = closes[instrument.id]
  const affected = state.accounts.flatMap(({ id, name }) => {
    const days = daysIn(id, instrument)
    return days.length ? [{ name, days }] : []
  })
  const days = [...new Set(affected.flatMap((account) => account.days))].toSorted()
  const dayText = (day: string) =>
    day.slice(0, 4) === today.slice(0, 4) ? formatDayMonth(day) : formatShortDate(day)
  const name = splitName(ratioOf(series, last))
  const several = new Set(positions.map((position) => position.instrumentId)).size > 1
  const what =
    days.length === 1
      ? `un ${name} el ${dayText(last)}`
      : `${days.length} splits, el último ${name.replace(/^split /, '')} el ${dayText(last)}`
  const where = affected.length > 1 ? ` en ${LIST.format(affected.map(({ name }) => name))}` : ''
  return {
    instrumentId: instrument.id,
    day: last,
    text: `${several ? `${symbol} tuvo` : 'Tuvo'} ${what}. Revisa tus títulos${where}.`,
    changes: days.flatMap((day) => {
      const ratio = ratioOf(series, day)
      return ratio ? [changeLine(ratio, dayText(day))] : []
    }),
  }
}
