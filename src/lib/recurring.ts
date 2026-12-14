import type { PendingMovement, RecurringRule } from '../scripts/types'
import { MOVEMENT_TYPES } from '../domain/transactions/movement-types'

/**
 * Derived readings of the recurring collections (#613, following the pattern
 * #607 fixed for categories): the store keeps rules and their pendings by
 * the server's own ids, and «the open pendings», «the pendings of a rule»
 * and «the rules that generate pendings» are computed from those two lists
 * — never stored as parallel lists. A pending is a movement template plus a
 * date; the rule it hangs off is referenced by its server id.
 */

/** The pendings still waiting to be confirmed, in their stored order. */
export function openPendingMovements(
  pendingMovements: readonly PendingMovement[] | undefined,
): PendingMovement[] {
  return (pendingMovements ?? []).filter((item) => item.status === 'pending')
}

/** Every pending a rule generated, whatever its state, in stored order. */
export function pendingMovementsOfRule(
  pendingMovements: readonly PendingMovement[] | undefined,
  ruleId: string,
): PendingMovement[] {
  return (pendingMovements ?? []).filter((item) => item.ruleId === ruleId)
}

/**
 * The rules that generate pending movements (`generatesPendings`): not an
 * investment, whose repeating purchases live in Inversión and are not listed here.
 */
export function rulesThatGeneratePendings(
  recurringRules: readonly RecurringRule[] | undefined,
): RecurringRule[] {
  return (recurringRules ?? []).filter((rule) => MOVEMENT_TYPES[rule.type].generatesPendings)
}
