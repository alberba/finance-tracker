import { computed, reactive, ref, watch } from 'vue'

import { formatMonthName } from '../../../lib/format'
import { useBudgetStore } from '../../../stores/budget'
import { useNeonBudgetScreens } from './budget-screens'
import { undoPlanWrites } from './plan-undo'
import {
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
  const screens = useNeonBudgetScreens()

  const view = computed(() => screens.view)
  const position = computed(() => reviewPosition(view.value))
  const rows = computed(() => view.value.types.expense.rows)
  const categories = computed(() =>
    position.value ? reviewCategories(rows.value, position.value) : [],
  )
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
  const applied = computed(
    () => !!position.value && screens.reviewed?.month === position.value.closed,
  )
  const saving = ref(false)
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
    const writes = applyPlan(rows.value, changes.value, start)
    saving.value = true
    const saved = await budgetStore.saveBudgetPlans(
      writes.map(({ categoryId, after }) => ({ categoryId, plan: after })),
      current.year,
    )
    saving.value = false
    if (!saved) return false
    screens.reviewed = {
      month: current.closed,
      summary: `Cambios aplicados a ${applyRange(start)}`,
      async undo() {
        if (await undoPlanWrites(writes, current.year)) screens.reviewed = null
      },
    }
    return true
  }

  /** Takes every suggestion as it is, and applies the result. */
  function acceptAll(): void {
    for (const category of exceptions.value) pick(category, category.suggestion.mode)
    void apply()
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
