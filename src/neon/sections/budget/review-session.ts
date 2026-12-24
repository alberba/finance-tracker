import { computed, reactive, ref, shallowRef, watch } from 'vue'

import { previousPlan } from '../../../domain/budget/view-model'
import { formatMonthName } from '../../../lib/format'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useNeonBudgetScreens } from './budget-screens'
import { undoPlanWrites } from './plan-undo'
import {
  applyOverCopy,
  applyPlan,
  applyRange,
  defaultDraft,
  reviewCategories,
  reviewChanges,
  reviewPosition,
  reviewSummary,
  reviewTotals,
  type Decision,
  type DecisionMode,
  type ReviewCategory,
} from './review-view-model'

/**
 * The state of «Revisar {mes}»: the closed month category by category, the
 * decision taken on each and what «Aplicar» writes. The desktop screen and the
 * mobile one both read it, so they decide and apply by the same rules.
 */
export function useReviewSession() {
  const budgetStore = useBudgetStore()
  const financialStateStore = useFinancialStateStore()
  const screens = useNeonBudgetScreens()

  const view = computed(() => screens.view)
  const position = computed(() => reviewPosition(view.value))
  /** The year the changes apply to, and the closed month's: in January, the one before. */
  const applyRows = computed(() => view.value.types.expense.rows)
  const rows = computed(() => {
    const year = position.value?.year ?? view.value.year
    return year === view.value.year ? applyRows.value : screens.viewOf(year).types.expense.rows
  })
  /** In January, last December's plan while the new year has none: applying the changes copies it too. */
  const copied = computed(() => {
    if (!position.value || position.value.year === position.value.applyYear) return []
    const { categories, budgetCells } = financialStateStore.state
    return previousPlan({ year: position.value.applyYear, categories, budgetCells })
  })
  const applied = computed(
    () => !!position.value && screens.reviewed?.month === position.value.closed,
  )
  /** What was on screen when applying: the plan just written would take its own suggestions away. */
  const appliedCategories = shallowRef<ReviewCategory[] | null>(null)
  const categories = computed(() => {
    if (!position.value) return []
    if (applied.value && appliedCategories.value) return appliedCategories.value
    return reviewCategories(
      rows.value,
      position.value,
      copied.value.length ? rows.value : applyRows.value,
    )
  })
  const monthName = computed(() => (position.value ? formatMonthName(position.value.closed) : ''))
  const monthLower = computed(() => monthName.value.toLowerCase())
  const from = computed(() => position.value?.applyFrom ?? null)

  const decisions = reactive<Record<string, Decision | undefined>>({})
  // The mobile cover moves on to the next closed month: what was decided was for the other.
  watch(
    () => position.value?.closed,
    () => {
      for (const categoryId of Object.keys(decisions)) decisions[categoryId] = undefined
    },
    { flush: 'sync' },
  )
  const totals = computed(() => reviewTotals(categories.value, decisions))
  const changes = computed(() => reviewChanges(categories.value, decisions))
  const summary = computed(() => reviewSummary(categories.value))
  const canApply = computed(() => from.value !== null && changes.value.length > 0 && !applied.value)
  /** Categories whose suggestion is a change. */
  const exceptions = computed(() =>
    categories.value.filter((category) => category.suggestion.mode !== 'keep'),
  )
  /** Nothing suggested, but over budget this month: always in sight. */
  const overspent = computed(() =>
    categories.value.filter(
      (category) => category.suggestion.mode === 'keep' && category.overBudget,
    ),
  )
  /** The rest, «en orden», fold away. */
  const inOrder = computed(() =>
    categories.value.filter(
      (category) => category.suggestion.mode === 'keep' && !category.overBudget,
    ),
  )
  const showInOrder = ref(false)
  /** Folded, the ones with a decision stay: «Aplicar» would write them unseen. */
  const inOrderShown = computed(() =>
    showInOrder.value
      ? inOrder.value
      : inOrder.value.filter((category) => decisions[category.categoryId]),
  )

  function pick(category: ReviewCategory, mode: DecisionMode): void {
    decisions[category.categoryId] = { mode, draft: defaultDraft(category, mode) }
  }

  function draftOf(category: ReviewCategory): string {
    return decisions[category.categoryId]?.draft ?? ''
  }

  function setDraft(category: ReviewCategory, value: string): void {
    const current = decisions[category.categoryId]
    if (current) current.draft = value
  }

  function modeOf(category: ReviewCategory): DecisionMode | undefined {
    return decisions[category.categoryId]?.mode
  }

  /** Takes a decision back, to decide again. */
  function reopen(category: ReviewCategory): void {
    decisions[category.categoryId] = undefined
  }

  function isPressed(category: ReviewCategory, mode: DecisionMode): boolean {
    return modeOf(category) === mode
  }

  function showAmount(category: ReviewCategory): boolean {
    const mode = modeOf(category)
    return mode === 'up' || mode === 'down'
  }

  function apply(): void {
    const start = from.value
    const current = position.value
    if (!start || !current || !canApply.value) return
    const writes = copied.value.length
      ? applyOverCopy(copied.value, changes.value)
      : applyPlan(applyRows.value, changes.value, start)
    // What another device already put in the new year stays, as when copying the plan.
    const options = { onlyIfMissing: current.applyYear !== current.year }
    appliedCategories.value = categories.value
    budgetStore.saveBudgetPlans(
      writes.map(({ categoryId, after }) => ({ categoryId, plan: after })),
      current.applyYear,
      options,
    )
    screens.reviewed = {
      month: current.closed,
      summary: `Cambios aplicados a ${applyRange(current)}`,
      undo() {
        undoPlanWrites(writes, current.applyYear, options)
        screens.reviewed = null
      },
    }
  }

  /** Takes every suggestion as it is, and applies the result. */
  function acceptAll(): void {
    for (const category of exceptions.value) pick(category, category.suggestion.mode)
    apply()
  }

  function undo(): void {
    screens.reviewed?.undo()
  }

  return {
    position,
    rows,
    categories,
    exceptions,
    overspent,
    inOrder,
    showInOrder,
    inOrderShown,
    monthName,
    monthLower,
    from,
    copied,
    decisions,
    totals,
    changes,
    summary,
    applied,
    canApply,
    pick,
    draftOf,
    setDraft,
    modeOf,
    reopen,
    isPressed,
    showAmount,
    apply,
    acceptAll,
    undo,
  }
}
