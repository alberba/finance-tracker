import type { Goal, GoalKey } from '../scripts/types'

/**
 * Derived readings of the goal collection (#612, following the pattern #607
 * fixed for categories and #608 for accounts): the store keeps every goal
 * by the server's id and key, and «the savings goals» — those tied to a
 * saving category — and «the wealth goal of a slot» — those stored under a
 * slot key with no category — are computed from that one list. A slot with
 * no stored row reads as absent: no default amount is invented for it.
 */

/** A savings goal (objetivo de ahorro): tied to the saving category it sums. */
export function isSavingGoal(goal: Goal): boolean {
  return goal.categoryId !== null
}

/** Every savings goal, in stored order. */
export function savingGoals(goals: readonly Goal[] | undefined): Goal[] {
  return (goals ?? []).filter(isSavingGoal)
}

/** The wealth goal stored under a slot key; null when the slot has no row. */
export function wealthGoalOf(goals: readonly Goal[] | undefined, key: GoalKey): Goal | null {
  return (goals ?? []).find((goal) => goal.key === key && !isSavingGoal(goal)) ?? null
}

export function goalById(
  goals: readonly Goal[] | undefined,
  id: string | null | undefined,
): Goal | null {
  if (!id) return null
  return (goals ?? []).find((goal) => goal.id === id) ?? null
}
