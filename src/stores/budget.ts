import { ALL_MONTHS, atMonth, monthIndex, type Month } from '../lib/month'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { buildBudgetViewModel } from '../domain/budget/view-model'
import { categoriesOfKind, categoryNameOf } from '../lib/categories'
import { settledCategoryId } from '../lib/client/category-write'
import { syncBudgetEntry } from '../lib/client/command-mapping'
import type { BudgetType, Category, State } from '../scripts/types'
import { round2 } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'

export const useBudgetStore = defineStore('budget', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const viewModel = computed(() => buildBudgetViewModel(financialStateStore.state))
  const budget = computed(() => financialStateStore.budget)

  function getCategoriesForType(type: BudgetType): Category[] {
    return categoriesOfKind(financialStateStore.state.categories, type)
  }

  function ensureRow(draft: State, type: BudgetType, categoryId: string): number[] {
    draft.budget[type] ??= {}
    const row = (draft.budget[type][categoryId] ??= [])
    while (row.length < 12) row.push(0)
    return row
  }

  function syncMonths(categoryId: string, amounts: Map<Month, number>): void {
    if (!amounts.size || !categoryId) return
    const year = financialStateStore.year
    const currency = financialStateStore.currency
    void (async () => {
      // Addressed by the cell's own natural key — category, year, month
      // (ADR 0001; audit §4.4 — a year-less key let a same-month edit in
      // another year resolve to last year's row). The category id is the
      // one the row already carries; its create, if still queued, lands
      // first in the same flush.
      const settledId = await settledCategoryId(categoryId)
      if (!settledId) return
      for (const [month, amount] of amounts) {
        await syncBudgetEntry(settledId, year, month, amount, currency)
      }
    })()
  }

  function updateBudgetValue(
    type: BudgetType,
    categoryId: string,
    month: Month,
    value: number,
  ): void {
    const amount = round2(value)
    financialStateStore.commitState((draft) => {
      ensureRow(draft, type, categoryId)[monthIndex(month)] = amount
    })
    syncMonths(categoryId, new Map([[month, amount]]))
  }

  /** The twelve months of a category at once: one commit, a sync per month that changed. */
  function saveBudgetPlan(
    type: BudgetType,
    categoryId: string,
    plan: readonly number[],
    { notify = true }: { notify?: boolean } = {},
  ): void {
    const changed = new Map<Month, number>()
    financialStateStore.commitState((draft) => {
      const row = ensureRow(draft, type, categoryId)
      for (const month of ALL_MONTHS) {
        const amount = round2(atMonth(plan, month) ?? 0)
        if (row[monthIndex(month)] === amount) continue
        row[monthIndex(month)] = amount
        changed.set(month, amount)
      }
    })
    syncMonths(categoryId, changed)
    if (notify) {
      const name = categoryNameOf(financialStateStore.state.categories, categoryId)
      showToast(`Plan de ${name} guardado.`)
    }
  }

  return {
    viewModel,
    budget,
    getCategoriesForType,
    updateBudgetValue,
    saveBudgetPlan,
  }
})
