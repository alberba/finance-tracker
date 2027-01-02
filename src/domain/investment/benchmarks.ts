// The market indices the portfolio is compared with on the Inversión cover.
// Each one is read through a euro-listed accumulating ETF that tracks it, so
// its monthly closes already carry the dividends and the currency the
// portfolio is measured in. The IBEX 35 has no such ETF and is read as the
// price index.

export interface Benchmark {
  id: string
  name: string
  /** Yahoo Finance symbol whose monthly closes stand for the index. */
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

/**
 * What the money that went into the portfolio would be worth in the index,
 * put in on the same months. `value` and `invested` are the portfolio's series
 * (the year's opening point, then each month close); `closes` are the index's
 * closes on the same points. The index starts at the portfolio's opening value
 * and each month grows by the index's own change and takes that month's
 * contributions (or gives back its withdrawals) at the close. Points the index
 * has no close for are left out, so the result can be shorter than `value`.
 */
export function sameMoneyInIndex(
  value: readonly number[],
  invested: readonly number[],
  closes: readonly number[],
): number[] {
  const count = Math.min(value.length, invested.length, closes.length)
  if (!count) return []
  const series = [value[0]]
  for (let index = 1; index < count; index++) {
    const growth = closes[index - 1] > 0 ? closes[index] / closes[index - 1] : 1
    const flow = invested[index] - invested[index - 1]
    series.push(series[index - 1] * growth + flow)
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

/**
 * An index's closes on `count` month ends, from several years' (each with its previous December
 * first, oldest year first): `skip` is how many of the first year's to leave out. Each year goes on
 * from the last close of the one before, for two answers can be on different scales. With
 * `holdLast`, a last month with no session yet keeps the close before it. Empty when the index
 * does not reach the whole stretch.
 */
export function closesOver(
  years: ReadonlyArray<readonly number[]>,
  { skip, count, holdLast }: { skip: number; count: number; holdLast: boolean },
): number[] {
  const all: number[] = []
  for (const [position, closes] of years.entries()) {
    if (!closes.length || all.length !== (position ? position * 12 + 1 : 0)) return []
    const scale = position ? all[all.length - 1] / closes[0] : 1
    all.push(...closes.slice(position ? 1 : 0).map((close) => close * scale))
  }
  const closes = all.slice(skip, skip + count)
  if (holdLast && count > 1 && closes.length === count - 1) closes.push(closes[closes.length - 1])
  return closes.length === count ? closes : []
}
