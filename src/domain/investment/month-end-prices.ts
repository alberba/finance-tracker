import type { Quote, State } from '../../scripts/types'
import { baseCurrencyOf, findExchangeRate, type ExchangeRates } from './exchange-rates'
import { quotePrice } from './valuation'

// Lo que valía un título a fin de mes, en la divisa base, para proponer el
// cierre (#697): el cierre del instrumento con el tipo de ese día o, en el mes en
// curso, la cotización de hoy. Un precio o un tipo atrasado no sale: aquí o se
// sabe o no se sabe.

/** What one unit was worth in the base currency, by instrument id. */
export type UnitPrices = Readonly<Record<string, number>>

/** An instrument's monthly closes, in the currency they are quoted in. */
export interface InstrumentCloses {
  /** The previous December first, then each month of the year; null without a price. */
  closes: ReadonlyArray<number | null>
  currency: string
  /**
   * What one unit of `currency` was worth in the base currency at each close;
   * null where it is not known. Not needed when the closes are in the base one.
   */
  rates?: ReadonlyArray<number | null>
  /** Positions in `rates` that are the last known rate, not that month's. */
  lateRates?: readonly number[]
}

/** The close of a month in the base currency; null without a price or a rate. */
export function closeInBase(
  series: InstrumentCloses,
  month: number,
  baseCurrency: string,
): number | null {
  const close = series.closes[month] ?? null
  const rate = series.currency === baseCurrency ? 1 : (series.rates?.[month] ?? null)
  return close === null || rate === null ? null : close * rate
}

/** The closes of a past month whose price and rate are that month's. */
export function monthEndPrices(
  closes: Readonly<Record<string, InstrumentCloses>>,
  month: number,
  baseCurrency: string,
): UnitPrices {
  return Object.fromEntries(
    Object.entries(closes).flatMap(([instrumentId, series]) => {
      const price = series.lateRates?.includes(month)
        ? null
        : closeInBase(series, month, baseCurrency)
      return price === null ? [] : [[instrumentId, price]]
    }),
  )
}

const DAY_MS = 24 * 60 * 60 * 1000
/** The longest a market stays closed: an older price is not today's. */
const MAX_PRICE_AGE_MS = 10 * DAY_MS

/**
 * A quote is today's while its source confirmed it in the last day, however long
 * ago the market closed. Its `status` does not say it: every quote is «stale»
 * minutes after the close.
 */
function isTodaysQuote(quote: Quote, now: Date): boolean {
  return (
    now.getTime() - Date.parse(quote.fetchedAt) < DAY_MS &&
    now.getTime() - Date.parse(quote.timestamp) < MAX_PRICE_AGE_MS
  )
}

/** Today's quotes at today's rate, for the month in progress. */
export function todaysPrices(
  state: Pick<State, 'currency' | 'instruments' | 'quotes'>,
  { now, fxRates }: { now: Date; fxRates?: ExchangeRates },
): UnitPrices {
  const baseCurrency = baseCurrencyOf(state)
  return Object.fromEntries(
    state.instruments.flatMap((instrument) => {
      const quote = state.quotes[instrument.id]
      const price = quotePrice(quote, instrument, baseCurrency)
      if (!price || !isTodaysQuote(quote, now)) return []
      if (price.currency === baseCurrency) return [[instrument.id, price.amount]]
      const rate = findExchangeRate(price.currency, baseCurrency, fxRates)
      return rate && !rate.stale ? [[instrument.id, price.amount * rate.rate]] : []
    }),
  )
}
