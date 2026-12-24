import { ALL_MONTHS, atMonth, type Month } from '../lib/month'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { useToday } from '../composables/useToday'
import { buildBudgetViewModel } from '../domain/budget/view-model'
import { budgetCellKey, plannedAmount, upsertBudgetCell } from '../lib/budget-cells'
import { categoriesOfKind, categoryNameOf } from '../lib/categories'
import { publishBudgetCellSet } from '../lib/client/budget-write'
import type { Category } from '../scripts/types'
import { round2 } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

export const useBudgetStore = defineStore('budget', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const today = useToday()

  const viewModel = computed(() => buildBudgetViewModel(financialStateStore.state, today.value))

  function getCategoriesForType(type: Category['kind']): Category[] {
    return categoriesOfKind(financialStateStore.state.categories, type)
  }

  function syncMonths(categoryId: string, year: number, amounts: Map<Month, number>): void {
    if (!amounts.size || !categoryId) return
    const currency = financialStateStore.currency
    // Addressed by the cell's own natural key — category, explicit year,
    // month (ADR 0001; audit §4.4): the intention carries its year, so
    // editing another year's cell never depends on the active year. The
    // category id is the one the cell already carries (#624); its create,
    // if still landing in the queue, is awaited inside the intention so
    // the cell does not overtake it.
    for (const [month, amount] of amounts) {
      void useSyncStore().publishShown(
        'budgetCells',
        [budgetCellKey(categoryId, year, month)],
        publishBudgetCellSet(categoryId, year, month, amount, currency),
        undefined,
      )
    }
  }

  /** Fixes one cell's amount: the year travels in the intention (#609). */
  function updateBudgetValue(categoryId: string, year: number, month: Month, value: number): void {
    const amount = round2(value)
    financialStateStore.commitState((draft) => {
      draft.budgetCells = upsertBudgetCell(draft.budgetCells, { categoryId, year, month, amount })
    })
    syncMonths(categoryId, year, new Map([[month, amount]]))
  }

  /**
   * One category's twelve months of a year at once: one commit, a sync per
   * month that changed. `plan` is indexed from January (month 1 at index 0).
   */
  function saveBudgetPlan(
    categoryId: string,
    year: number,
    plan: readonly number[],
    { notify = true }: { notify?: boolean } = {},
  ): void {
    const changed = new Map<Month, number>()
    financialStateStore.commitState((draft) => {
      for (const month of ALL_MONTHS) {
        const amount = round2(atMonth(plan, month) ?? 0)
        if (plannedAmount(draft.budgetCells, categoryId, year, month) === amount) continue
        draft.budgetCells = upsertBudgetCell(draft.budgetCells, {
          categoryId,
          year,
          month,
          amount,
        })
        changed.set(month, amount)
      }
    })
    syncMonths(categoryId, year, changed)
    if (notify) {
      const name = categoryNameOf(financialStateStore.state.categories, categoryId)
      showToast(`Plan de ${name} guardado.`)
    }
  }

  return {
    viewModel,
    getCategoriesForType,
    updateBudgetValue,
    saveBudgetPlan,
  }
})
