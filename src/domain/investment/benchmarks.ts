import type { InvestedFlow } from './account-ledger'

// The market indices the portfolio is compared with on the Inversión cover.
// Each one is read through a euro-listed accumulating ETF that tracks it, so
// its closes already carry the dividends. The IBEX 35 has no such ETF and is read as the
// price index.

export interface Benchmark {
  id: string
  name: string
  /** Yahoo Finance symbol whose closes stand for the index. */
  symbol: string
  /** Its closes leave the dividends out, so it is easier to beat. */
  withoutDividends?: true
}

export const BENCHMARKS: readonly Benchmark[] = [
  { id: 'msci-world', name: 'MSCI World', symbol: 'EUNL.DE' },
  { id: 'sp-500', name: 'S&P 500', symbol: 'SXR8.DE' },
  { id: 'ibex-35', name: 'IBEX 35', symbol: '^IBEX', withoutDividends: true },
  { id: 'nasdaq-100', name: 'Nasdaq 100', symbol: 'SXRV.DE' },
  { id: 'stoxx-600', name: 'Stoxx 600', symbol: 'EXSA.DE' },
]

export const DEFAULT_BENCHMARK = BENCHMARKS[0].id

export const findBenchmark = (id: string): Benchmark | undefined =>
  BENCHMARKS.find((benchmark) => benchmark.id === id)

/** An index's prices over a year, all in the same currency. */
export interface BenchmarkCloses {
  /** The previous December's close first, then each month's; the current month's is the latest price. */
  closes: number[]
  /**
   * By day of the year, 0 being the previous 31 December: the last close up to that day, so a
   * day without a session has the one before it. Null where it is not known.
   */
  daily: Array<number | null>
}

/** An index's prices over a stretch of months that can cross years. */
export interface BenchmarkStretch {
  /** On its month ends, the first being the stretch's opening. */
  closes: number[]
  /** By day, from `firstDay`; it can begin before the stretch. Null where it is not known. */
  daily: Array<number | null>
  /** ISO day of the first price in `daily`. */
  firstDay: string
}

export const NO_BENCHMARK_STRETCH: BenchmarkStretch = { closes: [], daily: [], firstDay: '' }

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000

/** The price on a day; out of the days it has, that of the nearest one. */
function priceOn({ daily, firstDay }: BenchmarkStretch, date: string): number | null {
  const index = Math.min(Math.max(0, daysBetween(firstDay, date)), daily.length - 1)
  return daily[index] ?? null
}

/**
 * What the money that went into the portfolio would be worth in the index, put in (or taken out)
 * on the same days. `value` is the portfolio's series on month ends from `from`, and the index
 * starts worth the same. The result stops, shorter than `value`, at the first month whose close,
 * or the price on a day money moved, is not known.
 */
export function sameMoneyInIndex(
  value: readonly number[],
  flows: readonly InvestedFlow[],
  prices: BenchmarkStretch,
  from: number,
): number[] {
  const { closes } = prices
  const count = Math.min(value.length, closes.length)
  if (!count) return []
  const series = [value[0]]
  for (let month = 1; month < count; month++) {
    const growth = closes[month - 1] > 0 ? closes[month] / closes[month - 1] : 1
    let worth = series[month - 1] * growth
    for (const { date, amount } of flows.filter(({ at }) => at === from + month)) {
      const price = priceOn(prices, date)
      if (!price) return series
      worth += (amount * closes[month]) / price
    }
    series.push(worth)
  }
  return series
}

/**
 * The index's cumulative return in percent (17.5 for +17.5 %), counted from `start`:
 * a position in `closes`, 0 until then, and the day it falls on; without one, from the opening.
 */
export function cumulativeReturn(
  prices: BenchmarkStretch,
  start: { at: number; date: string | null },
): number[] {
  const { closes } = prices
  const base = start.date ? priceOn(prices, start.date) : closes[0]
  return base ? closes.map((close, at) => (at <= start.at ? 0 : (close / base - 1) * 100)) : []
}

/**
 * An index's prices on `count` month ends, from several years' (oldest first, the first one being
 * `firstYear`): `skip` is how many of the first year's month ends to leave out. Each year goes on
 * from the last close of the one before, for two answers can be on different scales. With
 * `holdLast`, a last month with no session yet keeps the close before it. Empty when the index
 * does not reach the whole stretch.
 */
export function pricesOver(
  years: readonly BenchmarkCloses[],
  {
    firstYear,
    skip,
    count,
    holdLast,
  }: { firstYear: number; skip: number; count: number; holdLast: boolean },
): BenchmarkStretch {
  const firstDay = `${firstYear - 1}-12-31`
  const all: number[] = []
  const daily: Array<number | null> = []
  for (const [position, year] of years.entries()) {
    if (!year.closes.length || all.length !== (position ? position * 12 + 1 : 0)) {
      return NO_BENCHMARK_STRETCH
    }
    const scale = position ? all[all.length - 1] / year.closes[0] : 1
    const skipped = position ? 1 : 0
    all.push(...year.closes.slice(skipped).map((close) => close * scale))
    // Days the year before does not have leave their place empty.
    const opening = daysBetween(firstDay, `${firstYear + position - 1}-12-31`)
    while (daily.length < opening + skipped) daily.push(null)
    daily.push(...year.daily.slice(skipped).map((price) => price && price * scale))
  }
  const closes = all.slice(skip, skip + count)
  if (holdLast && count > 1 && closes.length === count - 1) closes.push(closes[closes.length - 1])
  return closes.length === count ? { closes, daily, firstDay } : NO_BENCHMARK_STRETCH
}
