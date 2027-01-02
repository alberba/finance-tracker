import { asMonth, type Month } from '../../lib/month'
import { formatMonthName } from '../../lib/format'

// The stretch of months a section's charts draw, picked in its title
// (NeonRangePicker; DESIGN.md, «Selector de periodo»): a preset that ends at the
// shown month, or from a month typed by hand.

export type ChartPreset = '1m' | '3m' | '6m' | '1a'
export type ChartRange = ChartPreset | `from-${number}-${number}`

export interface Period {
  year: number
  month: Month
}

/** What a range picked by hand can start at. */
export interface RangeBounds {
  firstYear: number
  endYear: number
  endMonth: Month
}

export interface RangeOption {
  value: ChartRange
  label: string
  /** «ene – nov 2026»: the stretch it draws. */
  span: string
}

export const CHART_RANGES: ReadonlyArray<{ value: ChartPreset; label: string }> = [
  { value: '1m', label: 'Último mes' },
  { value: '3m', label: 'Últimos 3 meses' },
  { value: '6m', label: 'Últimos 6 meses' },
  { value: '1a', label: 'Último año' },
]

// Monthly points, one more than the months of the range so it spans them,
// into the year before when they reach that far.
export const RANGE_POINTS: Record<ChartPreset, number> = { '1m': 2, '3m': 4, '6m': 7, '1a': 13 }

export const SHORT_MONTHS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const

const shortMonth = ({ month }: Period): string => SHORT_MONTHS[month - 1]

export function customStart(range: ChartRange): Period | null {
  if (!range.startsWith('from-')) return null
  const [, year, rawMonth] = range.split('-')
  const month = asMonth(Number(rawMonth))
  return month ? { year: Number(year), month } : null
}

export function parseChartRange(
  input: string,
  { firstYear, endYear, endMonth }: RangeBounds,
): ChartRange | null {
  const match = /^(?:(0?[1-9]|1[0-2])\s*\/\s*)?([1-9][0-9]{3})$/.exec(input.trim())
  if (!match) return null
  const year = Number(match[2])
  const month = Number(match[1] ?? 1)
  if (year < firstYear || year > endYear || (year === endYear && month > endMonth)) return null
  return `from-${year}-${month}`
}

export function rangePoints(period: Period, range: ChartRange): number {
  const start = customStart(range)
  if (!start) return RANGE_POINTS[range as ChartPreset]
  return (period.year - start.year) * 12 + period.month - start.month + 1
}

export function monthNameAt(period: Period, includeYear: boolean): string {
  const month = formatMonthName(period.month)
  return includeYear ? `${month} ${period.year}` : month
}

export function sinceLabel(start: Period, period: Period): string {
  return `desde ${monthNameAt(start, start.year !== period.year).toLocaleLowerCase('es')}`
}

/** What the picker says for a range: «último año», «desde mayo». */
export function rangeLabel(period: Period, range: ChartRange): string {
  const start = customStart(range)
  if (start) return sinceLabel(start, period)
  const option = CHART_RANGES.find(({ value }) => value === range)
  return (option?.label ?? '').toLocaleLowerCase('es')
}

/** «sep – nov 2026», or both years when the stretch crosses January. */
export function spanText(start: Period, period: Period): string {
  const from = shortMonth(start)
  const to = shortMonth(period)
  if (start.year !== period.year) return `${from} ${start.year} – ${to} ${period.year}`
  return from === to ? `${to} ${period.year}` : `${from} – ${to} ${period.year}`
}

/** «dic 2026». */
export const shortMonthYear = (period: Period): string => `${shortMonth(period)} ${period.year}`

/**
 * The months an axis writes, as positions in `points`: at most `most`, counted back from the
 * last one. The first of each year carries it («ene 27») when the stretch crosses January.
 */
export function axisMonths(
  points: readonly Period[],
  most: number,
): Array<{ index: number; text: string }> {
  const last = points.length - 1
  const step = Math.ceil(points.length / most)
  const crosses = points[0]?.year !== points[last]?.year
  let year = 0
  return points
    .map((point, index) => ({ point, index }))
    .filter(({ index }) => (last - index) % step === 0)
    .map(({ point, index }) => {
      const first = point.year !== year
      year = point.year
      const month = shortMonth(point)
      return { index, text: crosses && first ? `${month} ${String(year).slice(2)}` : month }
    })
}
