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
}

export const BENCHMARKS: readonly Benchmark[] = [
  { id: 'msci-world', name: 'MSCI World', symbol: 'EUNL.DE' },
  { id: 'sp-500', name: 'S&P 500', symbol: 'SXR8.DE' },
  { id: 'ibex-35', name: 'IBEX 35', symbol: '^IBEX' },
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

/**
 * What the money that went into the portfolio would be worth in the index, put in (or taken out)
 * on the same days. `value` is the portfolio's series: the year's opening point, then each month
 * close. The index starts at the portfolio's opening value. The result stops, shorter than
 * `value`, at the first month whose close, or the price on a day money moved, is not known.
 */
export function sameMoneyInIndex(
  value: readonly number[],
  flows: readonly InvestedFlow[],
  { closes, daily }: BenchmarkCloses,
): number[] {
  const count = Math.min(value.length, closes.length)
  if (!count) return []
  const series = [value[0]]
  for (let month = 1; month < count; month++) {
    const growth = closes[month - 1] > 0 ? closes[month] / closes[month - 1] : 1
    let worth = series[month - 1] * growth
    for (const flow of flows.filter((each) => each.month === month)) {
      // Past the last price known there is nothing to grow yet.
      const price = daily[Math.min(flow.day, daily.length - 1)]
      if (!price) return series
      worth += (flow.amount * closes[month]) / price
    }
    series.push(worth)
  }
  return series
}

/**
 * The index's cumulative return in percent (17.5 for +17.5 %), counted from `start`:
 * a position in `closes`, 0 until then. Between two closes the index is taken to move
 * evenly, as only its month ends are known.
 */
export function cumulativeReturn(closes: readonly number[], start = 0): number[] {
  const before = closes[Math.floor(start)]
  const after = closes[Math.ceil(start)]
  const base = before + (after - before) * (start % 1)
  return base > 0
    ? closes.map((close, index) => (index <= start ? 0 : (close / base - 1) * 100))
    : []
}
