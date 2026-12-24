import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useToday } from '../../../composables/useToday'
import { previousPlan } from '../../../domain/budget/view-model'
import { formatMonthName } from '../../../lib/format'
import { ALL_MONTHS } from '../../../lib/month'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useNeonBudgetScreens } from './budget-screens'
import {
  categoryDetail,
  monthCategories,
  monthHero,
  monthPosition,
  spendChart,
  unbudgetedCategories,
} from './month-view-model'
import { undoPlanWrites } from './plan-undo'
import { prepareTarget } from './prepare-view-model'
import { reviewPosition } from './review-view-model'

export const ICON_REVIEW = 'M9 11l3 3 8-8M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11'
export const ICON_PREPARE = 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15h6'

export interface Entry {
  key: string
  title: string
  teaser: string
  done: boolean
  /** Waiting for the user: it carries the accent dot. */
  pending: boolean
  open: () => void
  undo?: () => void
  undoLabel?: string
}

/**
 * The cover of Presupuesto, «Este mes»: where the month stands, the two things
 * to do (review the closed month, prepare the next) and the category whose
 * detail is open. The desktop cover and the mobile one both read it.
 */
export function useMonthCover() {
  const budgetStore = useBudgetStore()
  const financialStateStore = useFinancialStateStore()
  const screens = useNeonBudgetScreens()
  const { reviewed, prepared } = storeToRefs(screens)
  const { viewModel } = storeToRefs(budgetStore)
  const { formatMoney } = useMoneyFormatter()
  const today = useToday()

  const position = computed(() => monthPosition(viewModel.value, today.value))
  const expenseRows = computed(() => viewModel.value.types.expense.rows)
  const categories = computed(() => monthCategories(expenseRows.value, position.value))
  const unbudgeted = computed(() => unbudgetedCategories(expenseRows.value, position.value))
  const hero = computed(() => monthHero(categories.value, position.value))
  const chart = computed(() => spendChart(financialStateStore.state.transactions, position.value))
  const monthName = computed(() => formatMonthName(position.value.month).toLowerCase())

  // In a past or future year there is nothing to do.
  const entries = computed<Entry[]>(() => {
    const list: Entry[] = []
    const review = reviewPosition(viewModel.value)
    if (review?.applyFrom) {
      const { closed } = review
      const name = formatMonthName(closed)
      const done = reviewed.value?.month === closed ? reviewed.value : null
      list.push({
        key: 'review',
        title: done ? `${name} revisado` : `Revisar ${name.toLowerCase()}`,
        teaser: done?.summary ?? '',
        done: !!done,
        pending: !done,
        open: () => screens.go('review'),
        undo: done?.undo,
        undoLabel: `Deshacer la revisión de ${name.toLowerCase()}`,
      })
    }
    const next = prepareTarget(viewModel.value)?.month
    if (next) {
      const name = formatMonthName(next)
      const done = prepared.value?.month === next ? prepared.value : null
      list.push({
        key: 'prepare',
        title: done ? `${name} preparado` : `Preparar ${name.toLowerCase()}`,
        teaser: done ? `${done.summary} · ver` : '',
        done: !!done,
        pending: false,
        open: () => screens.go('prepare'),
      })
    }
    return list
  })

  const copyLabel = computed(() =>
    previousPlan(financialStateStore.state).length
      ? `Copiar el plan de ${viewModel.value.year - 1}`
      : null,
  )

  /** Repeats last December's plan in the twelve months of a year that has none. */
  function copyPlan(): void {
    const { year } = viewModel.value
    const writes = previousPlan(financialStateStore.state).map(({ categoryId, amount }) => ({
      categoryId,
      before: ALL_MONTHS.map(() => 0),
      after: ALL_MONTHS.map(() => amount),
    }))
    budgetStore.saveBudgetPlans(
      writes.map(({ categoryId, after }) => ({ categoryId, plan: after })),
      year,
      { onlyIfMissing: true },
    )
    screens.copied = {
      message: `Plan de ${year - 1} copiado`,
      undo: () => undoPlanWrites(writes, year, { onlyIfMissing: true }),
    }
  }

  // The panel keeps the last category while it slides out.
  const openCategory = ref<string | null>(null)
  const shownCategory = ref<string | null>(null)
  const detailOpen = computed({
    get: () => openCategory.value !== null,
    set: (open) => {
      if (!open) openCategory.value = null
    },
  })

  function showCategory(categoryId: string): void {
    openCategory.value = shownCategory.value = categoryId
  }

  const detail = computed(() => {
    const row = expenseRows.value.find((candidate) => candidate.categoryId === shownCategory.value)
    return row ? categoryDetail(row, position.value) : null
  })

  return {
    viewModel,
    position,
    expenseRows,
    categories,
    unbudgeted,
    hero,
    chart,
    monthName,
    entries,
    copyLabel,
    copyPlan,
    openCategory,
    detailOpen,
    showCategory,
    detail,
    formatMoney,
    screens,
  }
}
