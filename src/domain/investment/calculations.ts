import type { MonthOrStart } from '../../lib/month'
import {
  computeAccountBalance as coreAccountBalance,
  getWealthByMonth as coreWealthByMonth,
  type Entity,
  type Snapshot,
  type Transaction,
  type WealthTotals,
} from '../../lib/finance-core'
import { snapshotsByMonth } from '../../lib/wealth-snapshots'
import { findLiquidityTargets } from '../../scripts/contribution-workflow'
import type { State } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'
import { round2 } from '../../scripts/utils'
import { bookValue, investedCapital, investmentLedgers, monthEnd } from './account-ledger'
import { todayAccountsAt, type InvestmentToday } from './investment-today'

function accounts(state: State): Entity[] {
  return state.accounts as Entity[]
}
function transactions(state: State): Transaction[] {
  return state.transactions as Transaction[]
}
/** The active year's snapshots by month: a derived reading of the one collection (#610). */
function snapshots(state: State): Record<string, Snapshot> {
  return snapshotsByMonth(state.wealthSnapshots, state.year)
}

/**
 * What each investment account is worth at any month end: by its closes and
 * movements, of whatever year, and at market in the month of `today`. The one
 * reading of it for every section.
 */
export function investmentValuesAt(
  state: Parameters<typeof investmentLedgers>[0],
  today?: InvestmentToday,
): (year: number, month: MonthOrStart) => (accountId: string) => number {
  const ledgers = investmentLedgers(state)
  return (year, month) => {
    const atMarket = todayAccountsAt(today, year, month)
    return (accountId) => {
      const ledger = ledgers.get(accountId)
      return (
        atMarket?.get(accountId)?.value ?? (ledger ? bookValue(ledger, monthEnd(year, month)) : 0)
      )
    }
  }
}

export function computeInvestmentValue(
  state: State,
  assetId: string,
  month: MonthOrStart,
  today?: InvestmentToday,
): number {
  return investmentValuesAt(state, today)(state.year, month)(assetId)
}

export function computeAccountBalance(
  state: State,
  accountId: string,
  month: MonthOrStart,
): number {
  return coreAccountBalance(
    accountId,
    month,
    accounts(state),
    transactions(state),
    snapshots(state),
  )
}

export function wealthByMonth(
  state: State,
  month: MonthOrStart,
  today?: InvestmentToday,
): WealthTotals {
  return coreWealthByMonth(
    month,
    accounts(state),
    transactions(state),
    snapshots(state),
    investmentValuesAt(state, today)(state.year, month),
  )
}

export function resolveInvestmentCategory(
  state: State,
  categoryId: string | null | undefined,
  fallbackCategory: string,
): string | null {
  const investmentCategory = (name: string) =>
    state.categories.find((category) => isTrade(category.kind) && category.name === name)?.id ??
    null
  const normalized = String(categoryId || '').trim()
  if (normalized) {
    return normalized
  }
  return investmentCategory(String(fallbackCategory || '').trim())
}

export function computeInvestedCapital(state: State, month: MonthOrStart): number {
  const at = monthEnd(state.year, month)
  return round2(
    [...investmentLedgers(state).values()].reduce(
      (sum, ledger) => sum + investedCapital(ledger, at),
      0,
    ),
  )
}

export function computeInvestedCapitalByAsset(
  state: State,
  assetId: string,
  month: MonthOrStart,
): number {
  const ledger = investmentLedgers(state).get(assetId)
  return ledger ? investedCapital(ledger, monthEnd(state.year, month)) : 0
}

export function computeTwrLiquidityValue(state: State, month: MonthOrStart): number {
  const matched = findLiquidityTargets(state.accounts, state.twrLiquidityAccountIds).matched
  return round2(
    matched.reduce((sum, account) => sum + computeAccountBalance(state, account.id, month), 0),
  )
}

export function computeInvestmentPortfolioValueForReturnMode(
  state: State,
  month: MonthOrStart,
  mode: 'simple' | 'twr',
  today?: InvestmentToday,
): number {
  const wealth = wealthByMonth(state, month, today)
  if (mode !== 'twr') {
    return round2(wealth.investment)
  }
  return round2(wealth.investment + computeTwrLiquidityValue(state, month))
}
