import type { State } from '../../scripts/types'
import { baseCurrencyOf } from './exchange-rates'
import { buildAccountPositions, type AccountPosition } from './positions'

// Evolución de cada posición de una cuenta, mes a mes (#563): los títulos a fin
// de mes por el cierre mensual del instrumento. Sin histórico de cotización el
// valor sale del reparto del cierre de la cuenta según lo invertido, el mismo
// que usa `buildAccountPositions` para una posición sin precio; un mes sin tipo
// de cambio, igual.

export interface PositionEvolution {
  instrumentId: string
  symbol: string
  /** Value in the base currency at each close: index 0 the opening point, index n month n. */
  values: number[]
  /**
   * Every month is valued with the instrument's closes and its own rate;
   * otherwise some are a share of the account or use a late rate.
   */
  priced: boolean
}

/** An instrument's monthly closes, in the currency they are quoted in. */
export interface InstrumentCloses {
  /** The previous December first, then each month of the year. */
  closes: readonly number[]
  currency: string
  /**
   * What one unit of `currency` was worth in the base currency at each close;
   * null where it is not known. Not needed when the closes are in the base one.
   */
  rates?: ReadonlyArray<number | null>
  /** Positions in `rates` that are the last known rate, not that month's. */
  lateRates?: readonly number[]
}

/**
 * The evolution of every position the account has held up to `throughMonth`.
 *
 * `closes` are the instruments' monthly closes by instrument id. A month
 * without a close or without a rate (or an instrument without history) is
 * valued by the share of the account's value; a month with no units is worth
 * zero. `today` are the account's positions today when the last month is the
 * current one: a quoted one's line ends at the value the position shows.
 */
export function buildPositionEvolution(
  state: State,
  accountId: string,
  throughMonth: number,
  closes: Record<string, InstrumentCloses>,
  today?: readonly AccountPosition[],
): PositionEvolution[] {
  const baseCurrency = baseCurrencyOf(state)
  const evolution = new Map<string, PositionEvolution>()

  for (let month = 0; month <= throughMonth; month++) {
    const unitPrices: Record<string, number> = {}
    for (const [instrumentId, series] of Object.entries(closes)) {
      const rate = series.currency === baseCurrency ? 1 : series.rates?.[month]
      const price = series.closes[month] * (rate ?? Number.NaN)
      if (Number.isFinite(price)) unitPrices[instrumentId] = price
    }
    const atMarket = month === throughMonth ? (today ?? []).filter(({ priced }) => priced) : []
    const byCloses = buildAccountPositions(state, month as 0, { unitPrices, accountId })
    const positions = [
      ...atMarket,
      ...byCloses.filter(
        ({ instrumentId }) => !atMarket.some((held) => held.instrumentId === instrumentId),
      ),
    ]
    for (const position of positions) {
      const line = evolution.get(position.instrumentId) ?? {
        instrumentId: position.instrumentId,
        symbol: position.symbol,
        values: Array.from({ length: throughMonth + 1 }, () => 0),
        priced: true,
      }
      evolution.set(position.instrumentId, line)
      line.values[month] = position.value
      const late = atMarket.includes(position)
        ? position.conversion?.rate?.stale
        : closes[position.instrumentId]?.lateRates?.includes(month)
      if (!position.priced || late) line.priced = false
    }
  }
  return [...evolution.values()]
}
