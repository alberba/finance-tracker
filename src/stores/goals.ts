import { defineStore } from 'pinia'

import { publishCategoryCreate } from '../lib/client/category-write'
import { goalById } from '../lib/goals'
import { newId } from '../lib/client/ids'
import {
  publishSavingGoalCreate,
  publishSavingGoalRemove,
  publishSavingGoalUpdate,
} from '../lib/client/saving-goal-write'
import type { Category, Goal } from '../scripts/types'
import { MOVEMENT_TYPES } from '../domain/transactions/movement-types'
import { confirmSaved, refuseDeleted } from './confirm-saved'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

export type SavingGoalInput = Omit<Goal, 'id' | 'key' | 'createdAt'>

const NOT_SAVED = 'No se pudo guardar el objetivo. Inténtalo de nuevo.'

export const useGoalsStore = defineStore('goals', () => {
  const financialStateStore = useFinancialStateStore()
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
    saved?: Goal,
  ): Pick<Goal, 'targetYear' | 'targetMonth' | 'monthlyAmount'> {
    return {
      ...(input.targetYear !== undefined && { targetYear: Math.trunc(input.targetYear) }),
      ...(input.targetMonth !== undefined && { targetMonth: Math.trunc(input.targetMonth) }),
      ...(input.monthlyAmount !== undefined && {
        monthlyAmount: financialStateStore.roundAmount(
          Math.max(input.monthlyAmount, 0),
          saved?.monthlyAmount,
        ),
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
      financialStateStore.roundAmount(input.targetAmount) > 0
    )
  }

  /** Mints the saving category a new goal sums, or reuses the one with that name. */
  function createSavingCategory(name: string): { id: string; queued: Promise<boolean> } {
    const trimmedName = name.trim()
    const existing = financialStateStore.state.categories.find(
      (category) => MOVEMENT_TYPES[category.kind].savingsGoal && category.name === trimmedName,
    )
    if (existing) return { id: existing.id, queued: Promise.resolve(true) }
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
    const queued = useSyncStore().publishShown(
      'categories',
      [category.id],
      publishCategoryCreate(category),
      false,
    )
    return { id: category.id, queued }
  }

  /**
   * `newCategoryName` creates the saving category the goal sums along with
   * it: its `create` is queued ahead of the goal's, so the two never race.
   * The goal's id is minted here, at acceptance (#612). False when it was not saved.
   */
  async function addSavingGoal(
    input: SavingGoalInput & { newCategoryName?: string },
    { message = 'Objetivo de ahorro guardado.' } = {},
  ): Promise<boolean> {
    if (!validSavingGoal(input, input.newCategoryName)) return false
    const created = input.newCategoryName?.trim()
      ? createSavingCategory(input.newCategoryName)
      : null
    const categoryId = created?.id ?? input.categoryId
    const id = newId()
    financialStateStore.commitState((draft) => {
      draft.goals.push({
        id,
        key: `saving:${id}`,
        name: input.name.trim(),
        categoryId,
        targetAmount: financialStateStore.roundAmount(input.targetAmount),
        createdAt: new Date().toISOString(),
        ...savingGoalPlan(input),
      })
    })
    const syncStore = useSyncStore()
    const published = syncStore.queueShown('goals', [id], async () => {
      // Without its category the server would refuse the goal.
      if (created && !(await created.queued)) return false
      return syncStore.runIntention(publishSavingGoalCreate(id), false)
    })
    return confirmSaved(published, { saved: message, failed: NOT_SAVED })
  }

  async function updateSavingGoal(id: string, input: SavingGoalInput): Promise<boolean> {
    const known = goalById(financialStateStore.state.goals, id)
    if (!known) return refuseDeleted()
    if (!validSavingGoal(input)) return false
    financialStateStore.commitState((draft) => {
      const goal = goalById(draft.goals, id)
      if (!goal) return
      goal.name = input.name.trim()
      goal.categoryId = input.categoryId
      goal.targetAmount = financialStateStore.roundAmount(input.targetAmount, goal.targetAmount)
      Object.assign(goal, savingGoalPlan(input, goal))
    })
    return confirmSaved(publishShownGoal(id, publishSavingGoalUpdate(known)), {
      saved: 'Objetivo de ahorro guardado.',
      failed: NOT_SAVED,
    })
  }

  /** The monthly amount planned for each goal, by id («Repartir el ahorro»). */
  function setSavingGoalMonthlyAmounts(
    amounts: Record<string, number>,
    message = 'Aportación guardada.',
  ): Promise<boolean> {
    const { goals } = financialStateStore.state
    const affectedIds = new Set<string>()
    financialStateStore.commitState((draft) => {
      for (const goal of draft.goals) {
        const amount = amounts[goal.id]
        if (amount !== undefined && Number.isFinite(amount)) {
          goal.monthlyAmount = financialStateStore.roundAmount(
            Math.max(amount, 0),
            goal.monthlyAmount,
          )
          affectedIds.add(goal.id)
        }
      }
    })
    const published = Promise.all(
      goals
        .filter(({ id }) => affectedIds.has(id))
        .map((goal) => publishShownGoal(goal.id, publishSavingGoalUpdate(goal))),
    ).then((queued) => queued.every(Boolean))
    return confirmSaved(published, {
      saved: message,
      failed: 'No se pudo guardar la aportación. Inténtalo de nuevo.',
    })
  }

  function removeSavingGoal(id: string): Promise<boolean> {
    const version = financialStateStore.state.goals.find((item) => item.id === id)?.version
    financialStateStore.commitState((draft) => {
      const index = draft.goals.findIndex((item) => item.id === id)
      if (index >= 0) draft.goals.splice(index, 1)
    })
    return confirmSaved(publishShownGoal(id, publishSavingGoalRemove(id, version)), {
      saved: 'Objetivo de ahorro eliminado.',
      failed: 'No se pudo eliminar el objetivo. Inténtalo de nuevo.',
    })
  }

  return {
    addSavingGoal,
    updateSavingGoal,
    setSavingGoalMonthlyAmounts,
    removeSavingGoal,
  }
})
