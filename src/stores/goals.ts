import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { buildGoalsViewModel, previewGoalEdit, type GoalDraft } from '../domain/goals/view-model'
import { publishCategoryCreate } from '../lib/client/category-write'
import { goalById } from '../lib/goals'
import { newId } from '../lib/client/ids'
import {
  publishSavingGoalCreate,
  publishSavingGoalRemove,
  publishSavingGoalUpdate,
} from '../lib/client/saving-goal-write'
import type { Category, Goal, GoalKey } from '../scripts/types'
import { MOVEMENT_TYPES } from '../domain/transactions/movement-types'
import { round2 } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'
import { useMarketStore } from './market'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'

export type SavingGoalInput = Omit<Goal, 'id' | 'key'>

export const useGoalsStore = defineStore('goals', () => {
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const uiStore = useUiStore()
  const { showToast } = useToast()

  /** The month the goals are measured at: the one Inversión analyses. */
  const month = computed(() => uiStore.ui.investmentMonth)
  const viewModel = computed(() =>
    buildGoalsViewModel(
      financialStateStore.state,
      month.value,
      new Date(),
      marketStore.investmentToday,
    ),
  )

  function preview(key: GoalKey, draft: GoalDraft) {
    return previewGoalEdit(
      financialStateStore.state,
      month.value,
      key,
      draft,
      new Date(),
      marketStore.investmentToday,
    )
  }

  /**
   * A savings-goal save that cannot be queued (an unresolved category, above
   * all) must not pass as saved: the success notice already shown is
   * replaced by the failure (#612).
   */
  function warnIfGoalNotSaved(published: Promise<boolean>): void {
    void published.then((saved) => {
      if (!saved) showToast('No se pudo guardar el objetivo de ahorro.')
    })
  }

  /** Publishes a goal the State already shows; it keeps it as it is until it is queued. */
  function publishShownGoal(
    id: string,
    publication: ReturnType<typeof publishSavingGoalCreate>,
  ): Promise<boolean> {
    return useSyncStore().publishShown('goals', [id], publication, false)
  }

  /** Deadline and monthly amount as given, rounded; what the input leaves out stays out. */
  function savingGoalPlan(
    input: SavingGoalInput,
  ): Pick<Goal, 'targetYear' | 'targetMonth' | 'monthlyAmount'> {
    return {
      ...(input.targetYear !== undefined && { targetYear: Math.trunc(input.targetYear) }),
      ...(input.targetMonth !== undefined && { targetMonth: Math.trunc(input.targetMonth) }),
      ...(input.monthlyAmount !== undefined && {
        monthlyAmount: round2(Math.max(input.monthlyAmount, 0)),
      }),
    }
  }

  function savingCategoryExists(categoryId: string | null): boolean {
    return financialStateStore.state.categories.some(
      (category) => category.id === categoryId && MOVEMENT_TYPES[category.kind].savingsGoal,
    )
  }

  function validSavingGoal(input: SavingGoalInput, newCategoryName?: string): boolean {
    return (
      Boolean(input.name.trim()) &&
      (Boolean(newCategoryName?.trim()) || savingCategoryExists(input.categoryId)) &&
      Number.isFinite(input.targetAmount) &&
      input.targetAmount > 0
    )
  }

  /** Mints the saving category a new goal sums, or reuses the one with that name. */
  function createSavingCategory(name: string): Category | null {
    const trimmedName = name.trim()
    if (!trimmedName) return null
    const existing = financialStateStore.state.categories.find(
      (category) => MOVEMENT_TYPES[category.kind].savingsGoal && category.name === trimmedName,
    )
    if (existing) return existing
    const category: Category = {
      id: newId(),
      kind: 'saving',
      name: trimmedName,
      sortOrder: financialStateStore.state.categories.filter(
        (item) => MOVEMENT_TYPES[item.kind].savingsGoal,
      ).length,
    }
    financialStateStore.commitState((draft) => {
      draft.categories.push(category)
    })
    void useSyncStore().publishShown(
      'categories',
      [category.id],
      publishCategoryCreate(category),
      false,
    )
    return category
  }

  /**
   * `newCategoryName` creates the saving category the goal sums along with
   * it: its `create` is queued ahead of the goal's, so the two never race.
   * The goal's id is minted here, at acceptance (#612).
   */
  function addSavingGoal(
    input: SavingGoalInput & { newCategoryName?: string },
    { message = 'Objetivo de ahorro guardado.' } = {},
  ): boolean {
    if (!validSavingGoal(input, input.newCategoryName)) return false
    const created = input.newCategoryName ? createSavingCategory(input.newCategoryName) : null
    const categoryId = created?.id ?? input.categoryId
    const id = newId()
    financialStateStore.commitState((draft) => {
      draft.goals.push({
        id,
        key: `saving:${id}`,
        name: input.name.trim(),
        categoryId,
        targetAmount: round2(input.targetAmount),
        ...savingGoalPlan(input),
      })
    })
    warnIfGoalNotSaved(publishShownGoal(id, publishSavingGoalCreate(id)))
    showToast(message)
    return true
  }

  function updateSavingGoal(id: string, input: SavingGoalInput): boolean {
    if (!validSavingGoal(input)) return false
    const known = goalById(financialStateStore.state.goals, id)
    financialStateStore.commitState((draft) => {
      const goal = goalById(draft.goals, id)
      if (!goal) return
      goal.name = input.name.trim()
      goal.categoryId = input.categoryId
      goal.targetAmount = round2(input.targetAmount)
      Object.assign(goal, savingGoalPlan(input))
    })
    if (known) warnIfGoalNotSaved(publishShownGoal(id, publishSavingGoalUpdate(known)))
    showToast('Objetivo de ahorro guardado.')
    return true
  }

  /** The monthly amount planned for each goal, by id («Repartir el ahorro»). */
  function setSavingGoalMonthlyAmounts(
    amounts: Record<string, number>,
    message = 'Aportación guardada.',
  ): void {
    const { goals } = financialStateStore.state
    const affectedIds = new Set<string>()
    financialStateStore.commitState((draft) => {
      for (const goal of draft.goals) {
        const amount = amounts[goal.id]
        if (amount !== undefined && Number.isFinite(amount)) {
          goal.monthlyAmount = round2(Math.max(amount, 0))
          affectedIds.add(goal.id)
        }
      }
    })
    for (const goal of goals) {
      if (!affectedIds.has(goal.id)) continue
      warnIfGoalNotSaved(publishShownGoal(goal.id, publishSavingGoalUpdate(goal)))
    }
    showToast(message)
  }

  function removeSavingGoal(id: string): void {
    const version = financialStateStore.state.goals.find((item) => item.id === id)?.version
    financialStateStore.commitState((draft) => {
      const index = draft.goals.findIndex((item) => item.id === id)
      if (index >= 0) draft.goals.splice(index, 1)
    })
    warnIfGoalNotSaved(publishShownGoal(id, publishSavingGoalRemove(id, version)))
    showToast('Objetivo de ahorro eliminado.')
  }

  return {
    month,
    viewModel,
    preview,
    addSavingGoal,
    updateSavingGoal,
    setSavingGoalMonthlyAmounts,
    removeSavingGoal,
  }
})
