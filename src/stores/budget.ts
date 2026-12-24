import { ALL_MONTHS, atMonth, type Month } from '../lib/month'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { useToday } from '../composables/useToday'
import { buildBudgetViewModel } from '../domain/budget/view-model'
import { budgetCellKey, plannedAmount, upsertBudgetCell } from '../lib/budget-cells'
import { categoriesOfKind, categoryNameOf } from '../lib/categories'
import { publishBudgetCellsCreate, publishBudgetCellSet } from '../lib/client/budget-write'
import type { BudgetCell, Category } from '../scripts/types'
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

  function syncCell({ categoryId, year, month, amount }: BudgetCell): void {
    // Addressed by the cell's own natural key — category, explicit year,
    // month (ADR 0001; audit §4.4): the intention carries its year, so
    // editing another year's cell never depends on the active year. The
    // category id is the one the cell already carries (#624); its create,
    // if still landing in the queue, is awaited inside the intention so
    // the cell does not overtake it.
    void useSyncStore().publishShown(
      'budgetCells',
      [budgetCellKey(categoryId, year, month)],
      publishBudgetCellSet(categoryId, year, month, amount, financialStateStore.currency),
      undefined,
    )
  }

  /** Fixes one cell's amount: the year travels in the intention (#609). */
  function updateBudgetValue(categoryId: string, year: number, month: Month, value: number): void {
    const cell = { categoryId, year, month, amount: round2(value) }
    financialStateStore.commitState((draft) => {
      draft.budgetCells = upsertBudgetCell(draft.budgetCells, cell)
    })
    syncCell(cell)
  }

  /**
   * Whole-year plans of several categories at once: one commit, and a sync per month that changed.
   * The months that had no cell yet are queued together. `plan` is indexed from January (month 1
   * at index 0).
   */
  function saveBudgetPlans(
    plans: readonly { categoryId: string; plan: readonly number[] }[],
    year: number,
  ): void {
    const created: BudgetCell[] = []
    const changed: BudgetCell[] = []
    financialStateStore.commitState((draft) => {
      const known = new Set(
        draft.budgetCells.map((cell) => budgetCellKey(cell.categoryId, cell.year, cell.month)),
      )
      for (const { categoryId, plan } of plans) {
        for (const month of ALL_MONTHS) {
          const amount = round2(atMonth(plan, month) ?? 0)
          if (plannedAmount(draft.budgetCells, categoryId, year, month) === amount) continue
          const cell = { categoryId, year, month, amount }
          draft.budgetCells = upsertBudgetCell(draft.budgetCells, cell)
          ;(known.has(budgetCellKey(categoryId, year, month)) ? changed : created).push(cell)
        }
      }
    })
    for (const cell of changed) syncCell(cell)
    if (created.length) {
      void useSyncStore().publishShown(
        'budgetCells',
        created.map((cell) => budgetCellKey(cell.categoryId, cell.year, cell.month)),
        publishBudgetCellsCreate(created, financialStateStore.currency),
        undefined,
      )
    }
  }

  /** One category's twelve months of a year (`saveBudgetPlans`), confirmed with a toast. */
  function saveBudgetPlan(categoryId: string, year: number, plan: readonly number[]): void {
    saveBudgetPlans([{ categoryId, plan }], year)
    const name = categoryNameOf(financialStateStore.state.categories, categoryId)
    showToast(`Plan de ${name} guardado.`)
  }

  return {
    viewModel,
    getCategoriesForType,
    updateBudgetValue,
    saveBudgetPlan,
    saveBudgetPlans,
  }
})
