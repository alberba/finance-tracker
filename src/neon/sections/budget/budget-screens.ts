import { defineStore } from 'pinia'
import { computed, reactive, ref } from 'vue'

import { useToday } from '../../../composables/useToday'
import { buildBudgetViewModel, type BudgetViewModel } from '../../../domain/budget/view-model'
import type { Month } from '../../../lib/month'
import { useFinancialStateStore } from '../../../stores/financial-state'
import type { PrepareTarget, StartMode } from './prepare-view-model'
import type { Decision, ReviewPosition } from './review-view-model'

// Presentation state of Presupuesto (#433): which of its four screens
// is showing, and what the user finished this session from the cover's
// entries, so «Revisar septiembre» reads «Septiembre revisado» with its undo.
// Nothing here is persisted: the plans themselves go through the budget store.

export type BudgetScreen = 'month' | 'review' | 'prepare' | 'year'

export interface ReviewOutcome {
  /** The closed month that was reviewed. */
  month: Month
  /** «Cambios aplicados a octubre–diciembre». */
  summary: string
  /** Puts back the months that still hold what the review applied. */
  undo: () => Promise<void>
}

export interface PrepareOutcome {
  /** The month that was prepared. */
  month: Month
  /** «Guardado para noviembre y diciembre». */
  summary: string
}

export interface CopyOutcome {
  /** «Plan de 2026 copiado». */
  message: string
  /** Empties the months that still hold what was copied. */
  undo: () => Promise<void>
}

function emptyPrepareDraft() {
  return {
    chosenStart: null as StartMode | null,
    /** The stored plan of each row when that start was chosen or, if edited, at its last edit. */
    storedAtStart: {} as Record<string, number>,
    edited: {} as Record<string, number>,
    drafts: {} as Record<string, string>,
    repeat: false,
    confirmation: '',
  }
}

export const useNeonBudgetScreens = defineStore('neon-budget-screens', () => {
  const screen = ref<BudgetScreen>('month')
  const today = useToday()
  const openedOn = ref(today.value)
  /** The cover follows today; the other screens keep the day they were opened on. */
  const day = computed(() => (screen.value === 'month' ? today.value : openedOn.value))
  /** The budget as of `day`: a screen opened before New Year keeps its year too. */
  const view = computed(() => {
    const { state } = useFinancialStateStore()
    const turned =
      day.value.getFullYear() !== state.year && state.year === today.value.getFullYear()
    return viewOf(turned ? day.value.getFullYear() : state.year)
  })

  /** The budget of another year, as of the same day. */
  function viewOf(year: number): BudgetViewModel {
    return buildBudgetViewModel({ ...useFinancialStateStore().state, year }, day.value)
  }
  const reviewed = ref<ReviewOutcome | null>(null)
  const prepared = ref<PrepareOutcome | null>(null)
  const copied = ref<CopyOutcome | null>(null)
  const prepareDraft = reactive(emptyPrepareDraft())
  let preparePeriod = ''
  /** What was decided in «Revisar {mes}» and not applied yet, and the plan each was decided on. */
  const reviewDraft = reactive({
    decisions: {} as Record<string, Decision | undefined>,
    plans: {} as Record<string, number>,
  })
  let reviewPeriod = ''

  function clearPrepareDraft(): void {
    Object.assign(prepareDraft, emptyPrepareDraft())
  }

  function setPreparePeriod(target: PrepareTarget | null): void {
    const period = target ? `${target.year}-${target.month}` : ''
    if (preparePeriod === period) return
    preparePeriod = period
    clearPrepareDraft()
  }

  function clearReviewDraft(): void {
    for (const id of Object.keys(reviewDraft.decisions)) delete reviewDraft.decisions[id]
  }

  function setReviewPeriod(position: ReviewPosition | null): void {
    const period = position ? `${position.year}-${position.closed}-${position.applyYear}` : ''
    if (reviewPeriod === period) return
    reviewPeriod = period
    clearReviewDraft()
  }

  function go(next: BudgetScreen): void {
    // What is not saved yet waits for the person to come back.
    if (prepareDraft.confirmation && next !== 'prepare') clearPrepareDraft()
    openedOn.value = today.value
    screen.value = next
  }

  return {
    screen,
    day,
    view,
    viewOf,
    reviewed,
    prepared,
    copied,
    prepareDraft,
    clearPrepareDraft,
    setPreparePeriod,
    reviewDraft,
    clearReviewDraft,
    setReviewPeriod,
    go,
  }
})
