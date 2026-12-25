import { computed, reactive, ref, shallowRef, watch } from 'vue'

import { previousPlan } from '../../../domain/budget/view-model'
import { formatMonthName } from '../../../lib/format'
import { useBudgetStore } from '../../../stores/budget'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useNeonBudgetScreens } from './budget-screens'
import { undoPlanWrites } from './plan-undo'
import {
  applyPlan,
  applyRange,
  defaultDraft,
  plansOf,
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
  /** In January, last year's plan for the months of the new one without any: applying fills them too. */
  const copied = computed(() => {
    if (!position.value || position.value.year === position.value.applyYear) return []
    const { categories, budgetCells } = financialStateStore.state
    const { applyYear, applyFrom } = position.value
    return previousPlan({ year: applyYear, categories, budgetCells }, applyFrom ?? 1).writes
  })
  /** What the months to come have, or will have once copied. */
  const plans = computed(() => {
    const current = plansOf(applyRows.value)
    for (const { categoryId, after } of copied.value) {
      if (current.has(categoryId)) current.set(categoryId, after)
    }
    return current
  })
  const applied = computed(
    () => !!position.value && screens.reviewed?.month === position.value.closed,
  )
  const saving = ref(false)
  /** What was on screen when applying: the plan just written would take its own suggestions away. */
  const appliedCategories = shallowRef<ReviewCategory[] | null>(null)
  const categories = computed(() => {
    if (!position.value) return []
    if ((applied.value || saving.value) && appliedCategories.value) return appliedCategories.value
    return reviewCategories(rows.value, position.value, view.value.currency, plans.value)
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
  const changes = computed(() => reviewChanges(categories.value, decisions, view.value.currency))
  const summary = computed(() => reviewSummary(categories.value, view.value.currency))
  const canApply = computed(
    () => from.value !== null && changes.value.length > 0 && !applied.value && !saving.value,
  )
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

  /** Whether applying leaves some month of a changed category as it was. */
  const skipsMonths = computed(() =>
    categories.value.some(
      ({ categoryId, skipsMonths: skips }) =>
        skips && changes.value.some((change) => change.categoryId === categoryId),
    ),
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

  /** False when the changes were not saved. */
  async function apply(): Promise<boolean> {
    const start = from.value
    const current = position.value
    if (!start || !current || !canApply.value) return false
    const stored = plansOf(applyRows.value)
    const changed = applyPlan(plans.value, changes.value, start).map((write) => ({
      ...write,
      before: stored.get(write.categoryId) ?? write.before,
    }))
    const writes = [
      ...copied.value.filter((copy) => !changed.some((w) => w.categoryId === copy.categoryId)),
      ...changed,
    ]
    // What another device already put in the new year stays, as when copying the plan.
    const options = { onlyIfMissing: current.applyYear !== current.year }
    appliedCategories.value = categories.value
    saving.value = true
    const saved = await budgetStore.saveBudgetPlans(
      writes.map(({ categoryId, after }) => ({ categoryId, plan: after })),
      current.applyYear,
      options,
    )
    saving.value = false
    if (!saved) return false
    screens.reviewed = {
      month: current.closed,
      summary: `Cambios aplicados a ${applyRange(current)}`,
      async undo() {
        if (await undoPlanWrites(writes, current.applyYear, options)) screens.reviewed = null
      },
    }
    return true
  }

  /** Takes every suggestion as it is, and applies the result. */
  async function acceptAll(): Promise<void> {
    for (const category of exceptions.value) pick(category, category.suggestion.mode)
    await apply()
  }

  async function undo(): Promise<void> {
    await screens.reviewed?.undo()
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
    skipsMonths,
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
