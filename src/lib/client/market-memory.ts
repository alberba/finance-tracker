import type { BenchmarkCloses } from '../../domain/investment/benchmarks'
import type { ExchangeRate, ExchangeRates } from '../../domain/investment/exchange-rates'
import type { InstrumentCloses } from '../../domain/investment/month-end-prices'
import type { Quote } from '../../scripts/types'
import { hasSignedOut } from './signed-out'

/**
 * The last market data this device saw, per user: what the screens draw at once
 * while the provider answers. Only a head start: the fresh answer always
 * replaces it. It names the user's instruments, so logout forgets it.
 */

/** A quote and the source it was read from; another source makes it useless. */
export interface RememberedQuote {
  source: string
  quote: Quote
}

const PREFIX = 'finance-market:'

function read(userId: string, key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(`${PREFIX}${userId}:${key}`) ?? 'null')
  } catch {
    return null // Storage blocked or an unreadable entry: wait for the provider.
  }
}

function write(userId: string, key: string, value: unknown): void {
  if (hasSignedOut(userId)) return
  try {
    localStorage.setItem(`${PREFIX}${userId}:${key}`, JSON.stringify(value))
  } catch {
    // Not remembered; the next visit waits for the provider.
  }
}

/**
 * An index's prices last seen under `key` in `base`; null when there are none. The month closes
 * alone, as they were kept before their days, are not enough.
 */
export function recallBenchmark(
  userId: string | null,
  key: string,
  base: string,
): BenchmarkCloses | null {
  const stored = (userId ? read(userId, `closes:${key}`) : null) as
    (Partial<BenchmarkCloses> & { base?: string }) | null
  if (stored?.base !== base || !stored.closes?.length || !Array.isArray(stored.daily)) return null
  return { closes: stored.closes, daily: stored.daily }
}

export function rememberBenchmark(
  userId: string | null,
  key: string,
  base: string,
  { closes, daily }: BenchmarkCloses,
): void {
  if (userId && closes.length) write(userId, `closes:${key}`, { base, closes, daily })
}

/** An instrument's closes with their rates, last seen under `key`; null when there are none. */
export function recallSeries(userId: string | null, key: string): InstrumentCloses | null {
  const series = (userId ? read(userId, `series:${key}`) : null) as Partial<InstrumentCloses> | null
  if (!series || typeof series.currency !== 'string' || !Array.isArray(series.closes)) return null
  return series.closes.every((close) => close === null || Number.isFinite(close))
    ? (series as InstrumentCloses)
    : null
}

export function rememberSeries(userId: string | null, key: string, series: InstrumentCloses): void {
  if (userId && series.closes.length) write(userId, `series:${key}`, series)
}

/**
 * The last exchange rates, so that a remembered price in another currency has
 * its conversion. They come back as late: today's are still to be asked for.
 */
export function recallRates(userId: string | null): ExchangeRates {
  const stored = userId ? read(userId, 'rates') : null
  if (!stored || typeof stored !== 'object') return {}
  return Object.fromEntries(
    Object.entries(stored as Record<string, Partial<ExchangeRate> | null>).flatMap(
      ([pair, value]) =>
        Number.isFinite(value?.rate) && typeof value?.date === 'string'
          ? [[pair, { rate: value.rate!, date: value.date, stale: true }]]
          : [],
    ),
  )
}

export function rememberRates(userId: string | null, rates: ExchangeRates): void {
  if (userId) write(userId, 'rates', rates)
}

function isRememberedQuote(value: unknown): value is RememberedQuote {
  const { source, quote } = (value ?? {}) as Partial<RememberedQuote>
  return (
    typeof source === 'string' &&
    quote?.source !== 'unavailable' &&
    Number.isFinite(quote?.price) &&
    typeof quote?.currency === 'string' &&
    typeof quote.timestamp === 'string'
  )
}

/** The last quote of each instrument, by instrument id. */
export function recallQuotes(userId: string | null): Record<string, RememberedQuote> {
  const stored = userId ? read(userId, 'quotes') : null
  if (!stored || typeof stored !== 'object') return {}
  return Object.fromEntries(Object.entries(stored).filter(([, value]) => isRememberedQuote(value)))
}

export function rememberQuotes(
  userId: string | null,
  quotes: Record<string, RememberedQuote>,
): void {
  if (userId) write(userId, 'quotes', quotes)
}

/** Deletes everything remembered for a user. */
export function forgetMarket(userId: string): void {
  try {
    const own = `${PREFIX}${userId}:`
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(own)) localStorage.removeItem(key)
    }
  } catch {
    // Storage blocked: nothing was remembered either.
  }
}
