import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { buildGoalsViewModel, previewGoalEdit } from '../domain/goals/view-model'
import { publishCategoryCreate, settledCategoryId } from '../lib/client/category-write'
import { syncListDiff } from '../lib/client/command-mapping'
import { newId } from '../lib/client/ids'
import type { Category, Goal, GoalKey, SavingGoal } from '../scripts/types'
import { round2, uid } from '../scripts/utils'
import { useFinancialStateStore } from './financial-state'
import { useUiStore } from './ui'

export const useGoalsStore = defineStore('goals', () => {
  const financialStateStore = useFinancialStateStore()
  const uiStore = useUiStore()
  const { showToast } = useToast()

  /** The month the goals are measured at: the one Inversión analyses. */
  const month = computed(() => uiStore.ui.investmentMonth)
  const viewModel = computed(() => buildGoalsViewModel(financialStateStore.state, month.value))

  function preview(key: GoalKey, draft: Goal) {
    return previewGoalEdit(financialStateStore.state, month.value, key, draft)
  }

  /** A savings goal travels as a `goal` row tied to its saving category, by id. */
  async function buildSavingGoalData(goal: SavingGoal) {
    const categoryId = await settledCategoryId(goal.categoryId)
    if (!categoryId) return null
    return {
      key: `saving:${goal.id}`,
      categoryId,
      name: goal.name,
      targetAmount: goal.targetAmount,
      currency: financialStateStore.currency,
      // The plan travels only once set, so a goal without it sends what it always did.
      ...(goal.targetYear !== undefined && { targetYear: goal.targetYear }),
      ...(goal.targetMonth !== undefined && { targetMonth: goal.targetMonth }),
      ...(goal.monthlyAmount !== undefined && { monthlyAmount: goal.monthlyAmount }),
    }
  }

  /** Deadline and monthly amount as given, rounded; what the input leaves out stays out. */
  function savingGoalPlan(
    input: Omit<SavingGoal, 'id'>,
  ): Pick<SavingGoal, 'targetYear' | 'targetMonth' | 'monthlyAmount'> {
    return {
      ...(input.targetYear !== undefined && { targetYear: Math.trunc(input.targetYear) }),
      ...(input.targetMonth !== undefined && { targetMonth: Math.trunc(input.targetMonth) }),
      ...(input.monthlyAmount !== undefined && {
        monthlyAmount: round2(Math.max(input.monthlyAmount, 0)),
      }),
    }
  }

  function commitSavingGoals(change: (goals: SavingGoal[]) => void, message: string): void {
    const before = financialStateStore.state.savingGoals
    financialStateStore.commitState((draft) => change(draft.savingGoals))
    void syncListDiff('goal', before, financialStateStore.state.savingGoals, buildSavingGoalData)
    showToast(message)
  }

  function savingCategoryExists(categoryId: string | null): boolean {
    return financialStateStore.state.categories.some(
      (category) => category.id === categoryId && category.kind === 'saving',
    )
  }

  function validSavingGoal(input: Omit<SavingGoal, 'id'>, newCategoryName?: string): boolean {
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
      (category) => category.kind === 'saving' && category.name === trimmedName,
    )
    if (existing) return existing
    const category: Category = {
      id: newId(),
      kind: 'saving',
      name: trimmedName,
      sortOrder: financialStateStore.state.categories.filter((item) => item.kind === 'saving')
        .length,
    }
    financialStateStore.commitState((draft) => {
      draft.categories.push(category)
    })
    void publishCategoryCreate(category)
    return category
  }

  /**
   * `newCategoryName` creates the saving category the goal sums along with
   * it: its `create` is queued ahead of the goal's, so the two never race.
   */
  function addSavingGoal(
    input: Omit<SavingGoal, 'id'> & { newCategoryName?: string },
    { message = 'Objetivo de ahorro guardado.' } = {},
  ): boolean {
    if (!validSavingGoal(input, input.newCategoryName)) return false
    const created = input.newCategoryName ? createSavingCategory(input.newCategoryName) : null
    const categoryId = created?.id ?? input.categoryId
    commitSavingGoals((goals) => {
      goals.push({
        id: uid('saving-goal'),
        name: input.name.trim(),
        categoryId,
        targetAmount: round2(input.targetAmount),
        ...savingGoalPlan(input),
      })
    }, message)
    return true
  }

  function updateSavingGoal(id: string, input: Omit<SavingGoal, 'id'>): boolean {
    if (!validSavingGoal(input)) return false
    commitSavingGoals((goals) => {
      const goal = goals.find((item) => item.id === id)
      if (!goal) return
      goal.name = input.name.trim()
      goal.categoryId = input.categoryId
      goal.targetAmount = round2(input.targetAmount)
      Object.assign(goal, savingGoalPlan(input))
    }, 'Objetivo de ahorro guardado.')
    return true
  }

  /** The monthly amount planned for each goal, by id («Repartir el ahorro»). */
  function setSavingGoalMonthlyAmounts(
    amounts: Record<string, number>,
    message = 'Aportación guardada.',
  ): void {
    commitSavingGoals((goals) => {
      for (const goal of goals) {
        const amount = amounts[goal.id]
        if (amount !== undefined && Number.isFinite(amount)) {
          goal.monthlyAmount = round2(Math.max(amount, 0))
        }
      }
    }, message)
  }

  function removeSavingGoal(id: string): void {
    commitSavingGoals((goals) => {
      const index = goals.findIndex((item) => item.id === id)
      if (index >= 0) goals.splice(index, 1)
    }, 'Objetivo de ahorro eliminado.')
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
