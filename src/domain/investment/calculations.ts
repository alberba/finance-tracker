import { accountsOfKind } from '../../lib/accounts'
import type { MonthOrStart } from '../../lib/month'
import { findLiquidityTargets } from '../../scripts/contribution-workflow'
import type { Entity, State } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'
import { round2 } from '../../scripts/utils'
import { accountLedgers, bookValue, monthEnd, type AccountLedgers } from './account-ledger'
import { todayAccountsAt, type InvestmentToday } from './investment-today'

/**
 * What each account is worth at any month end: by its closes and movements,
 * of whatever year, and an investment one at market in the month of `today`.
 * What a liability owes is positive. The one reading of it for every section.
 */
export function accountValuesAt(
  ledgers: AccountLedgers,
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

/** The cash accounts the TWR portfolio counts besides the investment ones. */
export function twrLiquidityAccounts(state: State): Entity[] {
  return findLiquidityTargets(accountsOfKind(state.accounts, 'cash'), state.twrLiquidityAccountIds)
    .matched
}

/** The liquidity the TWR portfolio adds to the investment, at any month end. */
export function twrLiquidityAt(state: State): (month: MonthOrStart) => number {
  const matched = twrLiquidityAccounts(state)
  const valuesAt = accountValuesAt(accountLedgers(state))
  return (month) => {
    const valueOf = valuesAt(state.year, month)
    return round2(matched.reduce((sum, { id }) => sum + valueOf(id), 0))
  }
}
