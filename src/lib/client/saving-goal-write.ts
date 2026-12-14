import type { Goal } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  publishEntityCreate,
  publishEntityRemove,
  publishEntityUpdate,
  settledId,
  type EntityWriteAdapter,
} from './entity-write'

/**
 * Savings-goal writes as domain intentions (#612, following the pattern #607
 * fixed for categories and #611 for movements): creating, editing, planning
 * and deleting an objetivo de ahorro are addressed by the goal's own id —
 * fixed when the user accepts the change — and each command is rebuilt from
 * the live state in the store, never from a before/after list diff. The
 * saving category travels by its own id, settled through `entity-write.ts`:
 * while it cannot be resolved the write waits.
 *
 * Returns `false` when the category cannot be resolved or the queue leaves
 * the command unapplied, so the caller can show the failure instead of
 * reporting a save that never happened.
 */

const savingGoalAdapter: EntityWriteAdapter<Goal> = {
  entityType: 'goal',
  collection: (state) => state.goals,
  buildData: async (goal) => {
    const categoryId = await settledId('category', goal.categoryId)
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
  },
}

/** Publishes the creation of the savings goal with this id, already in the live state. */
export async function publishSavingGoalCreate(id: string): Promise<boolean> {
  return publishEntityCreate(savingGoalAdapter, id)
}

/** Publishes the live state of the savings goal with this id as an edit. */
export async function publishSavingGoalUpdate(id: string): Promise<boolean> {
  return publishEntityUpdate(savingGoalAdapter, id)
}

/** Publishes the removal of the savings goal with this id. */
export async function publishSavingGoalRemove(id: string): Promise<boolean> {
  return publishEntityRemove('goal', id)
}
