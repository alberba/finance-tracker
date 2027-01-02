import { baseCurrencyOf } from './exchange-rates'
import { YEAR_START, type Month } from '../../lib/month'
import { toSnapshotDate } from '../../scripts/contribution-workflow'
import {
  type Entity,
  type RecurringFrequency,
  type RecurringRule,
  type State,
} from '../../scripts/types'
import { accountsOfKind } from '../../lib/accounts'
import { round2 } from '../../scripts/utils'
import { accountValuesAt, twrLiquidityAt } from './calculations'
import { twrSeries } from './contributions'
import {
  accountLedgers,
  investedCapital,
  investmentLedgers,
  monthEnd,
  periodAt,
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
  /** Value and what had gone in at each of those points. */
  evolution: Array<{ value: number; invested: number }>
}

export interface InvestmentDashboardViewModel {
  /** The base currency every figure is in. */
  currency: string
  /** ISO date the figures refer to: the close of the analysed month. */
  asOf: string
  portfolioValue: number
  investedCapital: number
  gain: number
  displayReturn: number
  /** Investment accounts with value, by value. */
  accounts: InvestmentAccount[]
  /** What each account holds, one entry per account × instrument (see `buildAccountPositions`). */
  positions: AccountPosition[]
  /** What accounts hold with no instrument, when it is not negligible (see `buildUninstrumentedHoldings`). */
  uninstrumented: UninstrumentedHolding[]
  /** The `monthEnd` of each chart point, one month apart. */
  chartPoints: number[]
  /** € view: portfolio value against contributed capital. */
  valueSeries: ChartSeries[]
  /** % view: cumulative return of the portfolio. */
  percentSeries: ChartSeries[]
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

/** The `monthEnd` of the first movement or close of an investment account; null without any. */
export function firstInvestmentRecord(ledgers: AccountLedgers): number | null {
  const first = Math.min(
    ...investmentLedgers(ledgers).flatMap(([, { moves, closes }]) =>
      [...moves, ...closes].map(({ at }) => at).filter(Number.isFinite),
    ),
  )
  return Number.isFinite(first) ? first : null
}

/**
 * The portfolio at the close of `month`, its series from the month end `from` (the
 * opening of the year unless told otherwise). With `today` (`buildInvestmentToday`),
 * the current month is worth what the market says; the others keep their closes.
 */
export function buildInvestmentDashboardViewModel(
  state: State,
  month: Month,
  returnMode: ReturnMode,
  today?: InvestmentToday,
  ledgers: AccountLedgers = accountLedgers(state),
  from = monthEnd(state.year, YEAR_START),
): InvestmentDashboardViewModel {
  const isTWR = returnMode === 'twr'
  const assets = accountsOfKind(state.accounts, 'investment')
  const valuesAt = accountValuesAt(ledgers, today)
  const liquidityAt = isTWR ? twrLiquidityAt(state) : null
  const last = monthEnd(state.year, month)
  const valueOfAt = (at: number) => {
    const { year, month: m } = periodAt(at)
    return valuesAt(year, m)
  }
  const portfolioValueAt = (at: number) => {
    const valueOf = valueOfAt(at)
    const { year, month: m } = periodAt(at)
    const investment = round2(assets.reduce((sum, { id }) => sum + valueOf(id), 0))
    return liquidityAt ? round2(investment + liquidityAt(m, year)) : investment
  }
  const investedTotal = totalInvestedCapital(ledgers, last)
  const portfolioValue = portfolioValueAt(last)

  const twr = isTWR ? twrSeries(state, month, today, from) : []

  const simpleReturn =
    investedTotal <= 0 ? 0 : ((portfolioValue - investedTotal) / investedTotal) * 100
  const displayReturn = isTWR ? (twr.at(-1) ?? 0) : simpleReturn

  const chartPoints = Array.from({ length: last - from + 1 }, (_, index) => from + index)

  const portfolioTotalValues = chartPoints.map(portfolioValueAt)
  const portfolioInvestedCapital = chartPoints.map((at) => totalInvestedCapital(ledgers, at))
  const portfolioPercentages = isTWR
    ? twr
    : portfolioTotalValues.map((value, idx) => toGainPercent(value, portfolioInvestedCapital[idx]))

  const valued = assets
    .map((asset) => ({ asset, value: valueOfAt(last)(asset.id) }))
    .filter(({ value }) => value > 0)
    .sort((a, b) => b.value - a.value)
  const positionTotal = valued.reduce((sum, { value }) => sum + value, 0)

  const accounts: InvestmentAccount[] = valued.map(({ asset, value }) => {
    const ledger = ledgers.get(asset.id)
    const investedIn = (at: number) => (ledger ? investedCapital(ledger, at) : 0)
    const invested = investedIn(last)
    const evolution = chartPoints.map((at) => ({
      value: valueOfAt(at)(asset.id),
      invested: investedIn(at),
    }))
    return {
      id: asset.id,
      name: asset.name,
      value,
      invested,
      gain: value - invested,
      returnPct: toGainPercent(value, invested),
      weight: positionTotal > 0 ? (value / positionTotal) * 100 : 0,
      evolution,
    }
  })

  return {
    currency: baseCurrencyOf(state),
    asOf: toSnapshotDate(state.year, month),
    portfolioValue,
    investedCapital: investedTotal,
    gain: portfolioValue - investedTotal,
    displayReturn,
    accounts,
    ...holdingsAt(state, month, today, ledgers),
    chartPoints,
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
