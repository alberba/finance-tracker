import type { Quote, State } from '../../scripts/types'
import {
  baseCurrencyOf,
  convertAmount,
  findExchangeRate,
  type ExchangeRates,
} from './exchange-rates'
import { quotePrice } from './valuation'

// Lo que valía un título a fin de mes, en la divisa base, para proponer el
// cierre (#697): el cierre del instrumento con el tipo de ese día o, en el mes en
// curso, la cotización de hoy. Un precio o un tipo que puede no ser de ese día
// sale como dudoso, y la cuenta queda por revisar.

/** What one unit was worth in the base currency. */
export interface UnitPrice {
  amount: number
  /** The price or its rate may not be the ones of that day. */
  doubtful: boolean
}

/** By instrument id; one with no price at all is missing. */
export type UnitPrices = Readonly<Record<string, UnitPrice>>

/** An instrument's monthly closes, in the currency they are quoted in. */
export interface InstrumentCloses {
  /** The previous December first, then each month of the year; null without a price. */
  closes: ReadonlyArray<number | null>
  currency: string
  /** Positions in `closes` whose price may not be that month's last. */
  lateCloses?: readonly number[]
  /** ISO days of its splits: the closes are in units of after all of them. Null when unknown. */
  splits?: readonly string[] | null
  /** Titles after to titles before of each split, by its day: «10:1», «1:10». */
  splitRatios?: Readonly<Record<string, string>>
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

/** The closes of a past month. */
export function monthEndPrices(
  closes: Readonly<Record<string, InstrumentCloses>>,
  month: number,
  baseCurrency: string,
): UnitPrices {
  return Object.fromEntries(
    Object.entries(closes).flatMap(([instrumentId, series]) => {
      const amount = closeInBase(series, month, baseCurrency)
      return amount === null ? [] : [[instrumentId, { amount, doubtful: isLate(series, month) }]]
    }),
  )
}

/** The price or the rate of a month may not be that month's. */
export function isLate(series: InstrumentCloses | undefined, month: number): boolean {
  return Boolean(series?.lateCloses?.includes(month) || series?.lateRates?.includes(month))
}

const MINUTE_MS = 60 * 1000
/** Quotes are asked for every five minutes: past this, the last tries failed. */
const MAX_CONFIRMATION_AGE_MS = 30 * MINUTE_MS
/** The longest a market stays closed: an older price is not today's. */
const MAX_PRICE_AGE_MS = 10 * 24 * 60 * MINUTE_MS

/**
 * A quote is today's while its source has just confirmed it, however long ago
 * the market closed. Its `status` does not say it: every quote is «stale»
 * minutes after the close, and so is the one served when the source fails.
 */
function isTodaysQuote(quote: Quote, now: Date): boolean {
  return (
    !quote.isFallback &&
    now.getTime() - Date.parse(quote.fetchedAt) < MAX_CONFIRMATION_AGE_MS &&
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
      const amount = price && convertAmount(price.amount, price.currency, baseCurrency, fxRates)
      if (!price || amount === null) return []
      const rate = findExchangeRate(price.currency, baseCurrency, fxRates)
      const doubtful = !isTodaysQuote(quote, now) || Boolean(rate?.stale)
      return [[instrument.id, { amount, doubtful }]]
    }),
  )
}
