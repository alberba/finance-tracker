import type { Goal } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { settledCategoryId } from './category-write'
import { syncCreate, syncRemove, syncUpdate } from './command-mapping'

/**
 * Savings-goal writes as domain intentions (#612, following the pattern #607
 * fixed for categories and #611 for movements): creating, editing, planning
 * and deleting an objetivo de ahorro are addressed by the goal's own id —
 * fixed when the user accepts the change — and each command is rebuilt from
 * the live state in the store, never from a before/after list diff. The
 * saving category travels by its own id (`settledCategoryId`), waiting for
 * a still-queued create to land first.
 *
 * Returns `false` when the category cannot be resolved or the queue leaves
 * the command unapplied, so the caller can show the failure instead of
 * reporting a save that never happened.
 */

async function savingGoalData(goal: Goal): Promise<Record<string, unknown> | null> {
  const categoryId = await settledCategoryId(goal.categoryId)
  if (!categoryId) return null
  return {
    key: goal.key,
    categoryId,
    name: goal.name,
    targetAmount: goal.targetAmount,
    currency: useFinancialStateStore().currency,
    // The plan travels only once set, so a goal without it sends what it always did.
    ...(goal.targetYear !== undefined && { targetYear: goal.targetYear }),
    ...(goal.targetMonth !== undefined && { targetMonth: goal.targetMonth }),
    ...(goal.monthlyAmount !== undefined && { monthlyAmount: goal.monthlyAmount }),
  }
}

/** Publishes the creation of the savings goal with this id, already in the live state. */
export async function publishSavingGoalCreate(id: string): Promise<boolean> {
  const goal = liveSavingGoal(id)
  if (!goal) return false
  const data = await savingGoalData(goal)
  if (!data || !liveSavingGoal(id)) return false
  return (await syncCreate('goal', id, data)) !== false
}

/** Publishes the live state of the savings goal with this id as an edit. */
export async function publishSavingGoalUpdate(id: string): Promise<boolean> {
  const goal = liveSavingGoal(id)
  if (!goal) return false
  const data = await savingGoalData(goal)
  if (!data || !liveSavingGoal(id)) return false
  return (await syncUpdate('goal', id, data)) !== false
}

/** Publishes the removal of the savings goal with this id. */
export async function publishSavingGoalRemove(id: string): Promise<boolean> {
  return (await syncRemove('goal', id)) !== false
}

function liveSavingGoal(id: string): Goal | null {
  return useFinancialStateStore().state.goals.find((goal) => goal.id === id) ?? null
}
