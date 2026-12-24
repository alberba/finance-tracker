import type { PlanWrite } from '../../../domain/budget/view-model'
import { plannedAmount } from '../../../lib/budget-cells'
import { ALL_MONTHS } from '../../../lib/month'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { undoPlan } from './review-view-model'

/** Puts the plans of a year back as they were before `writes`, except the months changed since. */
export function undoPlanWrites(
  writes: readonly PlanWrite[],
  year: number,
  options: { onlyIfMissing?: boolean } = {},
): void {
  const financialStateStore = useFinancialStateStore()
  const plans = writes.map((write) => {
    const now = ALL_MONTHS.map((month) =>
      plannedAmount(financialStateStore.state.budgetCells, write.categoryId, year, month),
    )
    return { categoryId: write.categoryId, plan: undoPlan(write, now) }
  })
  useBudgetStore().saveBudgetPlans(plans, year, options)
}
