import { monthEnd, periodAt, type AccountLedgers } from '../../../domain/investment/account-ledger'
import { firstInvestmentRecord } from '../../../domain/investment/view-model'
import type { Month } from '../../../lib/month'
import {
  CHART_RANGES,
  customStart,
  parseChartRange,
  rangeLabel,
  rangePoints,
  spanText,
  type ChartRange,
  type RangeBounds,
  type RangeOption,
} from '../../ui/chart-range'

/** The stretch the cover of Inversión reads, and what its picker offers. */
export interface CoverRange {
  /** The `monthEnd` of its first point; the last is the analysed month's. */
  from: number
  /** «último año», «desde mayo». */
  label: string
  selected: ChartRange
  options: RangeOption[]
  bounds: RangeBounds
}

/**
 * The range picked, up to `month` of `year`. It crosses January, and a preset goes back no
 * further than the month before the first record of an investment account: that one is what the
 * portfolio began with. A start out of reach falls back to the last year.
 */
export function coverRange(
  ledgers: AccountLedgers,
  { year, month }: { year: number; month: Month },
  picked: ChartRange,
): CoverRange {
  const period = { year, month }
  const last = monthEnd(year, month)
  const first = Math.min(firstInvestmentRecord(ledgers) ?? last, last)
  const bounds = { firstYear: periodAt(first).year, endYear: year, endMonth: month }
  const start = customStart(picked)
  const selected = start && !parseChartRange(`${start.month}/${start.year}`, bounds) ? '1a' : picked
  const fromOf = (range: ChartRange) => {
    const from = last - rangePoints(period, range) + 1
    // A line needs two points.
    return Math.min(customStart(range) ? from : Math.max(from, first - 1), last - 1)
  }
  return {
    from: fromOf(selected),
    label: rangeLabel(period, selected),
    selected,
    options: CHART_RANGES.map((option) => ({
      ...option,
      span: spanText(periodAt(fromOf(option.value)), period),
    })),
    bounds,
  }
}
