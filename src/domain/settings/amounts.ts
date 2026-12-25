import type { State } from '../../scripts/types'

/** Whether something saved carries an amount, which a change of currency would relabel. */
export function hasAmounts(state: State): boolean {
  return (
    [
      state.transactions,
      state.contributions,
      state.wealthSnapshots,
      state.goals,
      state.recurringRules,
      state.subscriptions,
    ].some((rows) => rows.length > 0) ||
    state.accounts.some((account) => Number(account.openingBalance) !== 0) ||
    state.budgetCells.some((cell) => Number(cell.amount) !== 0)
  )
}
