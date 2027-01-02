import { ALL_MONTHS, atMonth, type Month } from '../lib/month'
import { Effect } from 'effect'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToday } from '../composables/useToday'
import { buildBudgetViewModel } from '../domain/budget/view-model'
import { budgetCellKey, plannedAmount, upsertBudgetCell } from '../domain/budget/cells'
import { categoriesOfKind, categoryNameOf } from '../domain/categories/categories'
import { publishBudgetCells, publishBudgetCellSet } from '../lib/client/budget-write'
import type { BudgetCell, Category } from '../domain/model'
import { confirmSaved } from './confirm-saved'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

const NOT_SAVED = 'No se pudo guardar el presupuesto. Inténtalo de nuevo.'

export const useBudgetStore = defineStore('budget', () => {
  const financialStateStore = useFinancialStateStore()

  const today = useToday()

  const viewModel = computed(() => buildBudgetViewModel(financialStateStore.state, today.value))

  function getCategoriesForType(type: Category['kind']): Category[] {
    return categoriesOfKind(financialStateStore.state.categories, type)
  }

  /** Publishes cells the State already shows; false, after telling the user, when they could not be queued. */
  function confirmCells(
    cells: readonly BudgetCell[],
    publication: ReturnType<typeof publishBudgetCells>,
    saved?: string,
  ): Promise<boolean> {
    return confirmSaved(
      useSyncStore().publishShown(
        'budgetCells',
        cells.map((cell) => budgetCellKey(cell.categoryId, cell.year, cell.month)),
        publication,
        false,
      ),
      { saved, failed: NOT_SAVED },
    )
  }

  /** Fixes one cell's amount: the year travels in the intention (#609). False when it was not saved. */
  function updateBudgetValue(
    categoryId: string,
    year: number,
    month: Month,
    value: number,
  ): Promise<boolean> {
    const saved = plannedAmount(financialStateStore.state.budgetCells, categoryId, year, month)
    const cell = { categoryId, year, month, amount: financialStateStore.roundAmount(value, saved) }
    financialStateStore.commitState((draft) => {
      draft.budgetCells = upsertBudgetCell(draft.budgetCells, cell)
    })
    // Addressed by the cell's own natural key — category, explicit year,
    // month (ADR 0001; audit §4.4): the intention carries its year, so
    // editing another year's cell never depends on the active year. The
    // category id is the one the cell already carries (#624); its create,
    // if still landing in the queue, is awaited inside the intention so
    // the cell does not overtake it.
    return confirmCells(
      [cell],
      publishBudgetCellSet(categoryId, year, month, cell.amount, financialStateStore.currency),
    )
  }

  /**
   * Whole-year plans of several categories at once: one commit, and the months that changed queued
   * together. `plan` is indexed from January (month 1 at index 0). With `onlyIfMissing`, a month
   * another device already wrote keeps its amount. `saved` is the notice once queued. False when
   * they were not saved.
   */
  function saveBudgetPlans(
    plans: readonly { categoryId: string; plan: readonly number[] }[],
    year: number,
    { saved, ...options }: { onlyIfMissing?: boolean; saved?: string } = {},
  ): Promise<boolean> {
    const cells: BudgetCell[] = []
    financialStateStore.commitState((draft) => {
      for (const { categoryId, plan } of plans) {
        for (const month of ALL_MONTHS) {
          const planned = plannedAmount(draft.budgetCells, categoryId, year, month)
          const amount = financialStateStore.roundAmount(atMonth(plan, month) ?? 0, planned)
          if (planned === amount) continue
          const cell = { categoryId, year, month, amount }
          draft.budgetCells = upsertBudgetCell(draft.budgetCells, cell)
          cells.push(cell)
        }
      }
    })
    return confirmCells(
      cells,
      cells.length
        ? publishBudgetCells(cells, financialStateStore.currency, options)
        : Effect.succeed(true),
      saved,
    )
  }

  /** One category's twelve months of a year (`saveBudgetPlans`), confirmed with a toast. */
  function saveBudgetPlan(
    categoryId: string,
    year: number,
    plan: readonly number[],
  ): Promise<boolean> {
    const name = categoryNameOf(financialStateStore.state.categories, categoryId)
    return saveBudgetPlans([{ categoryId, plan }], year, { saved: `Plan de ${name} guardado.` })
  }

  return {
    viewModel,
    getCategoriesForType,
    updateBudgetValue,
    saveBudgetPlan,
    saveBudgetPlans,
  }
})
