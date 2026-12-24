import { computeContributionMetrics } from '../../lib/finance-core'
import { ALL_MONTHS, type Month } from '../../lib/month'
import { deriveContributionFlow, toSnapshotDate } from '../../scripts/contribution-workflow'
import type { Contribution, State } from '../../scripts/types'
import { parseFloatSafe, round2 } from '../../scripts/utils'
import {
  accountLedgers,
  bookValue,
  investedCapital,
  investmentLedgers,
  monthEnd,
  type AccountLedger,
} from './account-ledger'
import { twrLiquidityAccounts } from './calculations'

const sumOf = <T>(items: readonly T[], amount: (item: T) => number) =>
  round2(items.reduce((sum, item) => sum + amount(item), 0))

/** The contributions saved with a date, one per date; the last one wins. */
function savedContributions(state: State): Contribution[] {
  const byDate = new Map<string, Contribution>()
  for (const item of state.contributions) {
    const date = String(item.portfolioDate || item.date || '').trim()
    if (!date) continue
    const derived = deriveContributionFlow(item)
    const flow = round2(derived.flow)
    byDate.set(date, {
      id: String(item.id || `contrib-${date}`),
      date,
      amount: round2(parseFloatSafe(item.amount, flow)),
      portfolioDate: date,
      portfolioValue: round2(parseFloatSafe(item.portfolioValue, 0)),
      flow,
      flowAllocations: derived.allocations,
      flowSource: derived.flowSource,
      warnings: Array.isArray(item.warnings)
        ? item.warnings.map((entry: unknown) => String(entry || '').trim()).filter(Boolean)
        : [],
    })
  }
  return [...byDate.values()]
}

/**
 * Whether the account shows up in the portfolio with this close: it holds an
 * opening, which costs nothing, and no opening balance said what it was worth.
 */
const joinsAt = (ledger: AccountLedger, at: number) =>
  ledger.openingBalance === 0 &&
  ledger.closes[0]?.at === at &&
  ledger.moves.some(({ tx }) => tx.side === 'opening')

/**
 * The points the TWR is measured at: every close, of any year, and the saved
 * contributions between them. Each carries the value of the portfolio
 * **before** its flow, so what goes in never reads as a gain.
 *
 * A close without a saved contribution takes its flow from the movements:
 * what went in and out of the portfolio's accounts since the close before it.
 * What moves between them (a purchase paid from the broker's cash) adds up to
 * nothing, and an opening is not money that went in.
 */
export function getContributionEntriesFromSnapshots(state: State): Contribution[] {
  const ledgers = accountLedgers(state)
  const portfolio = [
    ...investmentLedgers(ledgers).map(([, ledger]) => ledger),
    ...twrLiquidityAccounts(state).flatMap(({ id }) => ledgers.get(id) ?? []),
  ]
  const valueAt = (at: number) => sumOf(portfolio, (ledger) => bookValue(ledger, at))
  const saved = savedContributions(state)
  const measured = saved.filter((row) => row.portfolioValue > 0)
  const rows = [...measured]

  const savedFlow = (after: string, until: string) =>
    sumOf(
      measured.filter(({ date }) => date > after && date < until),
      (row) => row.flow,
    )
  const flowBetween = (from: number, to: number) =>
    sumOf(portfolio, (ledger) =>
      joinsAt(ledger, to)
        ? bookValue(ledger, to) - bookValue(ledger, from)
        : investedCapital(ledger, to) - investedCapital(ledger, from),
    )

  // Measuring starts at the first saved contribution or, without one before it, at the first close.
  const start = measured.map((row) => row.date.slice(0, 7)).toSorted()[0]
  let since = start
    ? { at: monthEnd(Number(start.slice(0, 4)), 0) + Number(start.slice(5)) - 1, date: start }
    : null

  const closes = [
    ...new Map(
      state.wealthSnapshots.map(({ year, month }) => [monthEnd(year, month), { year, month }]),
    ),
  ].toSorted(([a], [b]) => a - b)
  for (const [at, { year, month }] of closes) {
    const date = toSnapshotDate(year, month)
    const value = valueAt(at)
    const own = saved.find((row) => row.date === date)
    const from = since && since.at < at ? since : null
    if (own) {
      // Saved without its value: it is the close's, less what went in.
      if (own.portfolioValue <= 0 && value > 0) {
        rows.push({ ...own, portfolioValue: round2(value - own.flow) })
      }
    } else {
      if (!from && value <= 0) continue
      const flow = from ? flowNotSaved(flowBetween(from.at, at), savedFlow(from.date, date)) : 0
      rows.push({
        id: `contrib-snapshot-${year}-${month}`,
        date,
        amount: flow,
        portfolioDate: date,
        portfolioValue: round2(value - flow),
        flow,
        flowAllocations: [],
        flowSource: 'direct',
        warnings: [],
      })
    }
    since = { at, date }
  }
  return rows.toSorted((a, b) => a.date.localeCompare(b.date))
}

/** The part of a flow the saved contributions don't cover yet; never one against it. */
function flowNotSaved(flow: number, saved: number): number {
  return round2(
    flow > 0 ? Math.max(0, flow - Math.max(0, saved)) : Math.min(0, flow - Math.min(0, saved)),
  )
}

/**
 * The cumulative TWR in % at the opening of the year and at each month close
 * up to `month`, from the last point measured before the year. A month without
 * its own close keeps the last one before it, so a close that wasn't recorded
 * doesn't read as a fall to zero.
 */
export function twrSeries(state: State, month: Month): number[] {
  const metrics = computeContributionMetrics(getContributionEntriesFromSnapshots(state))
  const yearStart = `${state.year}-01-01`
  const base = metrics.findLast((metric) => metric.date < yearStart)?.nav ?? 100
  return [
    0,
    ...ALL_MONTHS.filter((m) => m <= month).map((m) => {
      const close = toSnapshotDate(state.year, m)
      const nav = metrics.findLast((metric) => metric.date <= close)?.nav ?? base
      return (nav / base - 1) * 100
    }),
  ]
}
