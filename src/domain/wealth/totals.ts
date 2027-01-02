import type { Account } from '../model'
import { round2 } from '../../lib/number'

export interface WealthTotals {
  liquidity: number
  investment: number
  liabilities: number
  net: number
}

/**
 * The wealth at one month over the one account collection (#608): each
 * account contributes by the `kind` it carries, so a kind change moves its
 * balance between the totals without any list to move it between.
 *
 * `valueOf` says what each account is worth that month (`accountValuesAt`).
 */
export function wealthTotals(
  accounts: readonly Pick<Account, 'id' | 'kind'>[],
  valueOf: (accountId: string) => number,
): WealthTotals {
  const totals = { cash: 0, investment: 0, liability: 0 }
  for (const { id, kind } of accounts) totals[kind] += valueOf(id)

  return {
    liquidity: round2(totals.cash),
    investment: round2(totals.investment),
    liabilities: round2(totals.liability),
    net: round2(totals.cash + totals.investment - totals.liability),
  }
}
