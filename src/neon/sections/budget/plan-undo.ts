import type { PlanWrite } from '../../../domain/budget/view-model'
import { plannedAmount } from '../../../domain/budget/cells'
import { ALL_MONTHS } from '../../../lib/month'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { undoPlan } from './review-view-model'

/**
 * Puts the plans of a year back as they were before `writes`, except the months changed since.
 * False when that was not saved.
 */
export function undoPlanWrites(
  writes: readonly PlanWrite[],
  year: number,
  options: { onlyIfMissing?: boolean } = {},
): Promise<boolean> {
  const financialStateStore = useFinancialStateStore()
  const plans = writes.map((write) => {
    const now = ALL_MONTHS.map((month) =>
      plannedAmount(financialStateStore.state.budgetCells, write.categoryId, year, month),
    )
    return { categoryId: write.categoryId, plan: undoPlan(write, now) }
  })
  return useBudgetStore().saveBudgetPlans(plans, year, options)
}
