import { plannedAmount } from '../../../lib/budget-cells'
import { ALL_MONTHS } from '../../../lib/month'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { undoPlan, type PlanWrite } from './review-view-model'

/** Puts the plans of a year back as they were before `writes`, except the months changed since. */
export function undoPlanWrites(writes: readonly PlanWrite[], year: number): void {
  const financialStateStore = useFinancialStateStore()
  for (const write of writes) {
    const now = ALL_MONTHS.map((month) =>
      plannedAmount(financialStateStore.state.budgetCells, write.categoryId, year, month),
    )
    useBudgetStore().saveBudgetPlan(write.categoryId, year, undoPlan(write, now), {
      notify: false,
    })
  }
}
