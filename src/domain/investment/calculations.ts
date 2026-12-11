import type { Month, MonthOrStart } from '../../lib/month'
import {
  computeAccountBalance as coreAccountBalance,
  computeInvestmentValue as coreInvestmentValue,
  getWealthByMonth as coreWealthByMonth,
  matchesInvestmentAsset,
  movementBelongsToInvestmentAsset,
  type Entity,
  type Snapshot,
  type Transaction,
  type WealthTotals,
} from '../../lib/finance-core'
import { accountsOfKind } from '../../lib/accounts'
import { snapshotsByMonth } from '../../lib/wealth-snapshots'
import { categoryNameOf } from '../../lib/categories'
import { findLiquidityTargets } from '../../scripts/contribution-workflow'
import type { State } from '../../scripts/types'
import { round2 } from '../../scripts/utils'

export { matchesInvestmentAsset }

/** The investment accounts of the one collection (#608): a derived reading. */
function assets(state: State): Entity[] {
  return accountsOfKind(state.accounts, 'investment') as Entity[]
}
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

export function computeInvestmentValue(state: State, assetId: string, month: MonthOrStart): number {
  return coreInvestmentValue(
    assetId,
    month,
    assets(state),
    transactions(state),
    snapshots(state),
    state.instruments,
    state.categories,
  )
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

export function wealthByMonth(state: State, month: MonthOrStart): WealthTotals {
  return coreWealthByMonth(
    month,
    accounts(state),
    transactions(state),
    snapshots(state),
    state.instruments,
    state.categories,
  )
}

export function isBitvavoBrokerAccount(state: State, accountId: string): boolean {
  const account = state.accounts.find((item) => item.id === accountId)
  return (
    String(account?.name || '')
      .trim()
      .toLowerCase() === 'bitvavo'
  )
}

export function resolveInvestmentCategory(
  state: State,
  accountId: string,
  categoryId: string | null | undefined,
  fallbackCategory: string,
): string | null {
  const investmentCategory = (name: string) =>
    state.categories.find((category) => category.kind === 'investment' && category.name === name)
      ?.id ?? null
  if (isBitvavoBrokerAccount(state, accountId)) {
    return investmentCategory('Crypto')
  }
  const normalized = String(categoryId || '').trim()
  if (normalized) {
    return normalized
  }
  return investmentCategory(String(fallbackCategory || '').trim())
}

export function computeInvestedCapital(state: State, month: Month): number {
  const openingCapital = assets(state).reduce(
    (sum, item) => sum + Number(item.openingBalance || 0),
    0,
  )
  const contributions = state.transactions
    .filter((item) => item.type === 'investment' && Number(item.month) <= month)
    .reduce((sum, item) => sum + Number(item.amount || 0), 0)
  return round2(openingCapital + contributions)
}

export function computeInvestedCapitalByAsset(
  state: State,
  assetId: string,
  month: MonthOrStart,
): number {
  const asset = assets(state).find((item) => item.id === assetId)
  if (!asset) {
    return 0
  }
  const openingCapital = Number(asset.openingBalance || 0)
  const contributions = state.transactions.reduce((sum, item) => {
    if (item.type !== 'investment') return sum
    if (Number(item.month) > month) return sum
    if (
      !movementBelongsToInvestmentAsset(
        item,
        asset as Entity,
        assets(state),
        state.instruments,
        categoryNameOf(state.categories, item.categoryId),
      )
    )
      return sum
    return sum + Number(item.amount || 0)
  }, 0)
  return round2(openingCapital + contributions)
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
): number {
  const wealth = wealthByMonth(state, month)
  if (mode !== 'twr') {
    return round2(wealth.investment)
  }
  return round2(wealth.investment + computeTwrLiquidityValue(state, month))
}
