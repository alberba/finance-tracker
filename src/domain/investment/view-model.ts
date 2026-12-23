import { ALL_MONTHS, atMonth, YEAR_START, type Month, type MonthOrStart } from '../../lib/month'
import {
  computeContributionMetrics as computeContributionMetricsCore,
  type ContributionEntry,
} from '../../lib/finance-core'
import { toSnapshotDate } from '../../scripts/contribution-workflow'
import {
  MONTHS,
  type Entity,
  type RecurringFrequency,
  type RecurringRule,
  type State,
} from '../../scripts/types'
import { accountsOfKind } from '../../lib/accounts'
import { round2 } from '../../scripts/utils'
import { accountValuesAt, twrLiquidityAt } from './calculations'
import { getContributionEntriesFromSnapshots } from './contributions'
import {
  accountLedgers,
  investedCapital,
  monthEnd,
  totalInvestedCapital,
  type AccountLedgers,
} from './account-ledger'
import { todayAccountsAt, type InvestmentToday } from './investment-today'
import {
  buildAccountHoldings,
  listUninstrumented,
  type AccountPosition,
  type UninstrumentedHolding,
} from './positions'

export type ReturnMode = 'simple' | 'twr'

/** One line of a chart: a value per chart point. */
export interface ChartSeries {
  name: string
  values: number[]
  /** A reference line, such as contributed capital. */
  dashed?: boolean
}

/**
 * An investment account as the cover lists it. An account is where money is, not
 * an asset: it carries no symbol, units or price. What it holds is its positions
 * (`InvestmentDashboardViewModel.positions`).
 */
export interface InvestmentAccount {
  id: string
  name: string
  value: number
  invested: number
  gain: number
  returnPct: number
  /** Share of the portfolio value, 0–100. */
  weight: number
  /** Gain over invested capital per chart point, same labels as the portfolio chart. */
  series: ChartSeries
  /** Value and what had gone in at each of those points. */
  evolution: Array<{ value: number; invested: number }>
}

export interface InvestmentDashboardViewModel {
  /** ISO date the figures refer to: the close of the analysed month. */
  asOf: string
  portfolioValue: number
  investedCapital: number
  gain: number
  displayReturn: number
  returnIsGood: boolean
  returnLabel: string
  /** Investment accounts with value, by value. */
  accounts: InvestmentAccount[]
  /** What each account holds, one entry per account × instrument (see `buildAccountPositions`). */
  positions: AccountPosition[]
  /** What accounts hold with no instrument, when it is not negligible (see `buildUninstrumentedHoldings`). */
  uninstrumented: UninstrumentedHolding[]
  /** € view: portfolio value against contributed capital. */
  valueSeries: ChartSeries[]
  /** % view: cumulative return of the portfolio. */
  percentSeries: ChartSeries[]
  chartLabels: string[]
}

function toGainPercent(value: number, investedCapital: number): number {
  return investedCapital <= 0 ? 0 : ((value - investedCapital) / investedCapital) * 100
}

/** Value used to decide if the asset has a position row for this month. */
export function positionValues(state: State): (asset: Entity, month: Month) => number {
  const valuesAt = accountValuesAt(accountLedgers(state))
  return (asset, month) => valuesAt(state.year, month)(asset.id)
}

/** The holdings of a month: today's at market, any other's by its closes. */
function holdingsAt(
  state: State,
  month: Month,
  today: InvestmentToday | undefined,
  ledgers: AccountLedgers,
) {
  const accounts = todayAccountsAt(today, state.year, month)
  if (!accounts) return buildAccountHoldings(state, month, { ledgers })
  const breakdowns = [...accounts.values()]
  return {
    positions: breakdowns.flatMap(({ positions }) => positions),
    uninstrumented: listUninstrumented(breakdowns),
  }
}

/**
 * The portfolio at the close of `month`. With `today` (`buildInvestmentToday`),
 * the current month is worth what the market says; the others keep their closes.
 */
export function buildInvestmentDashboardViewModel(
  state: State,
  month: Month,
  returnMode: ReturnMode,
  today?: InvestmentToday,
  ledgers: AccountLedgers = accountLedgers(state),
): InvestmentDashboardViewModel {
  const isTWR = returnMode === 'twr'
  const assets = accountsOfKind(state.accounts, 'investment')
  const valuesAt = accountValuesAt(ledgers, today)
  const investedAt = (m: MonthOrStart) => totalInvestedCapital(ledgers, monthEnd(state.year, m))
  const liquidityAt = isTWR ? twrLiquidityAt(state) : null
  const portfolioValueAt = (m: MonthOrStart) => {
    const valueOf = valuesAt(state.year, m)
    const investment = round2(assets.reduce((sum, { id }) => sum + valueOf(id), 0))
    return liquidityAt ? round2(investment + liquidityAt(m)) : investment
  }
  const investedTotal = investedAt(month)
  const portfolioValue = portfolioValueAt(month)

  const twrEntries = isTWR ? getContributionEntriesFromSnapshots(state) : []
  const twrMetrics = isTWR ? computeContributionMetricsCore(twrEntries as ContributionEntry[]) : []
  const twrByDate = new Map<string, number>()
  twrMetrics.forEach((metric) => twrByDate.set(metric.date, (metric.cumulativeReturn ?? 0) * 100))

  const simpleReturn =
    investedTotal <= 0 ? 0 : ((portfolioValue - investedTotal) / investedTotal) * 100
  const lastTWR =
    twrMetrics.length > 0 ? (twrMetrics[twrMetrics.length - 1].cumulativeReturn ?? 0) * 100 : 0
  const displayReturn = isTWR ? lastTWR : simpleReturn

  const chartMonths = ALL_MONTHS.filter((m) => m <= month)
  const chartPoints: MonthOrStart[] = [YEAR_START, ...chartMonths]
  const chartLabels = ['01/01', ...chartMonths.map((m) => atMonth(MONTHS, m))]

  const portfolioTotalValues = chartPoints.map(portfolioValueAt)
  const portfolioInvestedCapital = chartPoints.map(investedAt)
  const portfolioPercentages = isTWR
    ? chartPoints.map((m) =>
        m === YEAR_START ? 0 : (twrByDate.get(toSnapshotDate(state.year, m)) ?? 0),
      )
    : portfolioTotalValues.map((value, idx) => toGainPercent(value, portfolioInvestedCapital[idx]))

  const valued = assets
    .map((asset) => ({ asset, value: valuesAt(state.year, month)(asset.id) }))
    .filter(({ value }) => value > 0)
    .sort((a, b) => b.value - a.value)
  const positionTotal = valued.reduce((sum, { value }) => sum + value, 0)

  const accounts: InvestmentAccount[] = valued.map(({ asset, value }) => {
    const ledger = ledgers.get(asset.id)
    const investedIn = (m: MonthOrStart) =>
      ledger ? investedCapital(ledger, monthEnd(state.year, m)) : 0
    const invested = investedIn(month)
    const evolution = chartPoints.map((m) => ({
      value: valuesAt(state.year, m)(asset.id),
      invested: investedIn(m),
    }))
    return {
      id: asset.id,
      name: asset.name,
      value,
      invested,
      gain: value - invested,
      returnPct: toGainPercent(value, invested),
      weight: positionTotal > 0 ? (value / positionTotal) * 100 : 0,
      series: {
        name: asset.name,
        values: evolution.map((point) => toGainPercent(point.value, point.invested)),
      },
      evolution,
    }
  })

  return {
    asOf: toSnapshotDate(state.year, month),
    portfolioValue,
    investedCapital: investedTotal,
    gain: portfolioValue - investedTotal,
    displayReturn,
    returnIsGood: displayReturn >= 0,
    returnLabel: isTWR ? 'Rentabilidad TWR' : 'Rentabilidad estimada',
    accounts,
    ...holdingsAt(state, month, today, ledgers),
    valueSeries: [
      { name: 'Valor de cartera', values: portfolioTotalValues },
      {
        name: 'Capital aportado',
        values: portfolioInvestedCapital,
        dashed: true,
      },
    ],
    percentSeries: [
      {
        name: isTWR ? 'Cartera Total (TWR)' : 'Cartera Total',
        values: portfolioPercentages,
      },
    ],
    chartLabels,
  }
}

/** Purchases a frequency makes in a year, before its interval. */
const YEARLY_OCCURRENCES: Record<RecurringFrequency, number> = {
  daily: 365,
  weekly: 52,
  monthly: 12,
  monthEnd: 12,
  yearly: 1,
}

/** What a recurring purchase costs a month on average (weekly: × 52 ÷ 12). */
export function ruleMonthlyEquivalent(
  rule: Pick<RecurringRule, 'amount' | 'frequency' | 'interval'>,
): number {
  const interval = Math.max(1, Math.floor(rule.interval || 1))
  return round2((rule.amount * YEARLY_OCCURRENCES[rule.frequency]) / interval / 12)
}
