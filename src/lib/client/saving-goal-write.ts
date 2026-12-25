import { Effect } from 'effect'

import type { Goal } from '../../scripts/types'
import { changedFields } from '../changed-fields'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  awaitQueuedCreate,
  syncChanges,
  syncCreate,
  syncRemove,
  type IntentionError,
} from './command-mapping'
import type { ClientRuntimeServices } from './runtime'

/**
 * Savings-goal writes as domain intentions (#612, following the pattern #607
 * fixed for categories and #611 for movements): creating, editing, planning
 * and deleting an objetivo de ahorro are addressed by the goal's own id —
 * fixed when the user accepts the change — and each command is rebuilt from
 * the live state in the store, never from a before/after list diff. The
 * saving category travels by its own id (#624); a referenced create still
 * landing in this tab's queue is awaited so FIFO keeps the order.
 *
 * Returns `false` when the category cannot be resolved or the queue leaves
 * the command unapplied, so the caller can show the failure instead of
 * reporting a save that never happened. A row deleted before its turn
 * leaves nothing to save: its own removal follows. A typed queueing failure fails the
 * effect instead (#625); the store action running it shows it and reads
 * the failure back as `false`.
 */

function savingGoalFields(goal: Goal): Record<string, unknown> {
  return {
    key: goal.key,
    categoryId: goal.categoryId,
    name: goal.name,
    targetAmount: goal.targetAmount,
    currency: useFinancialStateStore().currency,
    // The plan travels only once set, so a goal without it sends what it always did.
    ...(goal.targetYear !== undefined && { targetYear: goal.targetYear }),
    ...(goal.targetMonth !== undefined && { targetMonth: goal.targetMonth }),
    ...(goal.monthlyAmount !== undefined && { monthlyAmount: goal.monthlyAmount }),
  }
}

function savingGoalData(
  goal: Goal,
): Effect.Effect<Record<string, unknown> | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (!goal.categoryId) return null
    yield* awaitQueuedCreate('category', goal.categoryId)
    return savingGoalFields(goal)
  })
}

/** Publishes the creation of the savings goal with this id, already in the live state. */
export function publishSavingGoalCreate(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const goal = liveSavingGoal(id)
    if (!goal) return true
    const data = yield* savingGoalData(goal)
    if (!liveSavingGoal(id)) return true
    if (!data) return false
    return (yield* syncCreate('goal', id, data)) !== false
  })
}

/** Publishes what changed in the savings goal since `known`; its deadline goes as a whole. */
export function publishSavingGoalUpdate(
  known: Goal,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const { id } = known
    const goal = liveSavingGoal(id)
    if (!goal) return true
    const version = goal.version
    const data = yield* savingGoalData(goal)
    if (!liveSavingGoal(id)) return true
    if (!data) return false
    const changes = changedFields(data, savingGoalFields(known), [['targetYear', 'targetMonth']])
    return yield* syncChanges('goal', id, changes, version)
  })
}

/**
 * Publishes the removal of the savings goal with this id. `version` is the
 * one the caller saw before removing it from the State (#624).
 */
export function publishSavingGoalRemove(
  id: string,
  version?: number,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    return (yield* syncRemove('goal', id, version)) !== false
  })
}

function liveSavingGoal(id: string): Goal | null {
  return useFinancialStateStore().state.goals.find((goal) => goal.id === id) ?? null
}
