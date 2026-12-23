import type { MonthOrStart } from '../../lib/month'
import {
  computeAccountBalance as coreAccountBalance,
  type Entity,
  type Snapshot,
  type Transaction,
} from '../../lib/finance-core'
import { snapshotsByMonth } from '../../lib/wealth-snapshots'
import { findLiquidityTargets } from '../../scripts/contribution-workflow'
import type { State } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'
import { round2 } from '../../scripts/utils'
import { bookValue, monthEnd, type InvestmentLedgers } from './account-ledger'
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
  ledgers: InvestmentLedgers,
  today?: InvestmentToday,
): (year: number, month: MonthOrStart) => (accountId: string) => number {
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

export function computeTwrLiquidityValue(state: State, month: MonthOrStart): number {
  const matched = findLiquidityTargets(state.accounts, state.twrLiquidityAccountIds).matched
  return round2(
    matched.reduce((sum, account) => sum + computeAccountBalance(state, account.id, month), 0),
  )
}
