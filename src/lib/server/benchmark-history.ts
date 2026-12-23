import { Effect } from 'effect'

import type { Benchmark } from '../../domain/investment/benchmarks'
import { yahooQuoteSymbol } from '../../domain/investment/symbol-matching'
import type { InstrumentQuoteSource } from '../../scripts/types'
import type { Http } from './http'
import { MarketQuoteError } from './market-data'
import { fetchMorningstarCloses, morningstarId, type MorningstarId } from './morningstar'
import { providerCurrency } from './provider-currency'
import { yahooFinance } from './yahoo-finance'

// Monthly closes of a market index or an instrument for one year: the close of
// the previous December (the year's opening point), then each month close up to
// the current month, whose close is the latest price. They change at most once a
// day for past months, so they are kept in memory for a few hours.

const TTL_MS = 6 * 60 * 60 * 1000
/** A past month still without its last price: it comes out in a day or two. */
const UNSETTLED_TTL_MS = 10 * 60 * 1000
const benchmarkCache = new Map<string, { at: number; closes: number[] }>()
const instrumentCache = new Map<string, { at: number; series: CloseSeries }>()

/** Monthly closes and the currency they are in, pence already turned into pounds. */
export interface CloseSeries {
  /** The previous December first; null where there is no price for the month end. */
  closes: Array<number | null>
  currency: string
  /** A month already over is still waiting for its last price. */
  unsettled?: true
}

/** Forgets every cached close (tests). */
export function clearClosesCache(): void {
  benchmarkCache.clear()
  instrumentCache.clear()
}

/** An index's closes, dividends included: they are read as a return, not as a price. */
export function loadBenchmarkCloses(
  benchmark: Benchmark,
  year: number,
): Effect.Effect<number[], MarketQuoteError> {
  const key = `${benchmark.symbol}:${year}`
  const hit = benchmarkCache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return Effect.succeed(hit.closes)

  return monthlyChart(benchmark.symbol, benchmark.name, year, `${year + 1}-01-01`).pipe(
    Effect.map((result) => {
      const { scale } = providerCurrency(result.meta?.currency, 'EUR')
      return monthlyCloses(result.quotes, year).map((close) => close * scale)
    }),
    Effect.tap((closes) => Effect.sync(() => benchmarkCache.set(key, { at: Date.now(), closes }))),
  )
}

/**
 * What one unit of an instrument really traded at on each month end, to value
 * the units held then. Yahoo first; a fund it does not know, or whose months it
 * leaves out, takes its net asset values from Morningstar.
 */
export function loadInstrumentCloses(
  instrument: InstrumentQuoteSource,
  year: number,
): Effect.Effect<CloseSeries, MarketQuoteError, Http> {
  return Effect.suspend(() => {
    const now = new Date()
    const ticker = yahooQuoteSymbol(instrument)
    const key = `${ticker}:${instrument.type}:${instrument.currency}:${year}`
    const hit = instrumentCache.get(key)
    const ttl = hit?.series.unsettled ? UNSETTLED_TTL_MS : TTL_MS
    if (
      hit &&
      now.getTime() - hit.at < ttl &&
      // The month that was in progress is over: its close is another one.
      new Date(hit.at).getUTCMonth() === now.getUTCMonth()
    ) {
      return Effect.succeed(hit.series)
    }

    const fund = morningstarId(instrument)
    const fromYahoo = yahooSeries(instrument, ticker, year, now)
    const series = fund
      ? fromYahoo.pipe(
          Effect.catch(() => Effect.succeed(null)),
          Effect.flatMap((yahoo) => {
            if (yahoo && pricedMonths(yahoo) >= elapsedMonths(year, now)) {
              return Effect.succeed(yahoo)
            }
            return morningstarSeries(fund, year, now).pipe(
              Effect.map((other) =>
                yahoo && pricedMonths(yahoo) >= pricedMonths(other) ? yahoo : other,
              ),
              Effect.catch((error) => (yahoo ? Effect.succeed(yahoo) : Effect.fail(error))),
            )
          }),
        )
      : fromYahoo
    return series.pipe(
      Effect.tap((loaded) =>
        Effect.sync(() => instrumentCache.set(key, { at: now.getTime(), series: loaded })),
      ),
    )
  })
}

const pricedMonths = ({ closes }: CloseSeries) => closes.filter((close) => close !== null).length

/** Month ends of the series reached so far, the previous December and the month in progress included. */
const elapsedMonths = (year: number, now: Date) => Math.min(13, monthIndex(now, year) + 1)

function yahooSeries(
  instrument: InstrumentQuoteSource,
  ticker: string,
  year: number,
  now: Date,
): Effect.Effect<CloseSeries, MarketQuoteError> {
  // Up to today even for a past year: a later split changes its prices too.
  const yearEnd = new Date(Date.UTC(year + 1, 0, 1))
  const until = now > yearEnd ? now : yearEnd
  return monthlyChart(ticker, instrument.symbol, year, until).pipe(
    Effect.map((result) => {
      const { code: currency, scale } = providerCurrency(result.meta?.currency, instrument.currency)
      const splits = result.events?.splits ?? []
      const prices = closesByMonth(result.quotes, year, ({ close }) => close)
      for (const [index, close] of prices) {
        prices.set(index, close * scale * splitFactorAfter(splits, year, index))
      }
      return toSeries(prices, currency, {
        year,
        now,
        lastPriceAt: result.meta?.regularMarketTime,
        daily: instrument.type === 'fund',
      })
    }),
  )
}

function morningstarSeries(
  fund: MorningstarId,
  year: number,
  now: Date,
): Effect.Effect<CloseSeries, MarketQuoteError, Http> {
  return fetchMorningstarCloses(fund, `${year - 1}-12-01`, 'daily').pipe(
    Effect.map((points) => {
      const bars = points.map(({ t, close }) => ({ date: new Date(t), close }))
      return toSeries(
        closesByMonth(bars, year, ({ close }) => close),
        'EUR',
        { year, now, lastPriceAt: bars.at(-1)?.date, daily: true },
      )
    }),
    Effect.mapError((error) => new MarketQuoteError({ message: error.message })),
  )
}

/**
 * Yahoo's `close` leaves dividends in but is restated for every later split.
 * This takes the split back out: the units held at that month end are the ones
 * from before it.
 */
function splitFactorAfter(splits: readonly Split[], year: number, index: number): number {
  return splits
    .filter((split) => monthIndex(split.date, year) > index)
    .reduce((factor, { numerator, denominator }) => {
      const ratio = numerator / denominator
      return Number.isFinite(ratio) && ratio > 0 ? factor * ratio : factor
    }, 1)
}

/**
 * The prices as a series, without the ones that are not their month's last: a
 * fund publishes its value a day or two later, and a halted share stops moving.
 */
function toSeries(
  prices: ReadonlyMap<number, number>,
  currency: string,
  {
    year,
    now,
    lastPriceAt,
    daily,
  }: { year: number; now: Date; lastPriceAt: Date | undefined; daily: boolean },
): CloseSeries {
  let unsettled = false
  const isFinal = (index: number) => {
    if (index >= monthIndex(now, year) || !lastPriceAt) return true
    if (lastPriceAt.getTime() >= lastPriceDay(year, index, daily)) return true
    unsettled = true
    return false
  }
  const closes = Array.from({ length: Math.max(-1, ...prices.keys()) + 1 }, (_, index) => {
    const price = prices.get(index)
    return price !== undefined && isFinal(index) ? price : null
  })
  return { closes, currency, ...(unsettled ? { unsettled } : {}) }
}

/**
 * The earliest day whose price can be the month's last: a fund's is that of the
 * last weekday; a market can be closed for a few days before the month ends.
 */
function lastPriceDay(year: number, index: number, daily: boolean): number {
  const end = new Date(Date.UTC(year, index, 0))
  if (daily) {
    while (end.getUTCDay() === 0 || end.getUTCDay() === 6) end.setUTCDate(end.getUTCDate() - 1)
  } else {
    end.setUTCDate(end.getUTCDate() - 7)
  }
  return end.getTime()
}

interface Split {
  date: Date
  numerator: number
  denominator: number
}

function monthlyChart(symbol: string, name: string, year: number, period2: string | Date) {
  return Effect.tryPromise({
    try: () =>
      yahooFinance.chart(symbol, { period1: `${year - 1}-12-01`, period2, interval: '1mo' }),
    catch: () => new MarketQuoteError({ message: `No se pudo consultar ${name}.` }),
  })
}

interface ChartBar {
  date: Date
  close: number | null
  adjclose?: number | null
}

/**
 * Months since the previous December. Yahoo dates each monthly bar at the start
 * of its month in the exchange's time zone, which can fall on the last day of
 * the previous month in UTC; `closesByMonth` moves it a few hours forward.
 */
function monthIndex(date: Date, year: number): number {
  return (date.getUTCFullYear() - year) * 12 + date.getUTCMonth() + 1
}

function closesByMonth(
  bars: readonly ChartBar[],
  year: number,
  priceOf: (bar: ChartBar) => number | null | undefined,
): Map<number, number> {
  const byMonth = new Map<number, number>()
  for (const bar of bars) {
    const close = priceOf(bar)
    if (close === null || close === undefined || !Number.isFinite(close)) continue
    const index = monthIndex(new Date(bar.date.getTime() + 12 * 60 * 60 * 1000), year)
    if (index >= 0 && index <= 12) byMonth.set(index, close)
  }
  return byMonth
}

/**
 * An index's close per month, December of the previous year first, adjusted for
 * dividends. A month without a close ends the series.
 */
export function monthlyCloses(bars: readonly ChartBar[], year: number): number[] {
  const byMonth = closesByMonth(bars, year, (bar) => bar.adjclose ?? bar.close)
  const closes: number[] = []
  for (let index = 0; byMonth.has(index); index++) closes.push(byMonth.get(index)!)
  return closes
}
