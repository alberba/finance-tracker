/**
 * Server-side recurring occurrence materialization (#656).
 *
 * The pure calendar lives in `src/domain/recurring/` and is shared with the
 * client. This module turns a stored rule plus a cut-off date (all its due
 * occurrences) into occurrences through the idempotent
 * repository `ensure`, then records the resulting `recurringRule` /
 * `pendingMovement` sync changes in one transaction so clients receive them
 * through bootstrap and `/api/changes` without waiting for the app to open.
 */

import { Effect } from 'effect'
import { DatabaseError, transaction, type Database } from '../../../db/database'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import type { CreatePendingMovementInput } from '../../../db/repositories/pending-movements'
import * as recurringRulesRepository from '../../../db/repositories/recurring-rules'
import type { RecurringRuleRow } from '../../../db/repositories/recurring-rules'
import { advanceRecurringRule, occurrenceTemplateFromRule } from '../../../domain/recurring/pending'
import { todayUTC } from '../../../domain/recurring/occurrences'
import type { RecurringRule } from '../../../scripts/types'
import { isValidISODate } from '../../../scripts/utils'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { recordSyncChange } from '../sync/record-change'
import { domainRuleOf } from './rule-template'

export { resolveOccurrence } from './resolve-occurrence'

/** The data was refused, by this module or inside a repository; a failing database is not. */
function isRejected(error: DatabaseError | RejectedCommandError): boolean {
  return (
    error instanceof RejectedCommandError ||
    (error instanceof DatabaseError && error.cause instanceof RejectedCommandError)
  )
}

/**
 * Materializes every due occurrence of the user's active rules up to
 * `throughDate` (today by default) using #656's idempotent server service.
 * Reconciliation preview, confirmation and incremental sync call this before
 * matching so a provider operation can fulfil an occurrence the client has
 * not materialized yet. Rules whose calendar is already ahead are a no-op.
 * A rule the repository rejects (one saved before investments required their
 * destination account) stays as it is and does not stop the rest.
 */
export function materializeDueOccurrences(
  userId: string,
  throughDate: string = todayUTC(),
): Effect.Effect<void, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const rules = yield* recurringRulesRepository.listByUser(userId)
    for (const rule of rules) {
      if (rule.status !== 'active') continue
      yield* materializeOccurrencesForRule(userId, rule.id, throughDate).pipe(
        Effect.catchIf(isRejected, () => Effect.void),
      )
    }
  })
}

function occurrenceInputFromRule(
  rule: RecurringRule,
  row: RecurringRuleRow,
  dueDate: string,
): CreatePendingMovementInput {
  const template = occurrenceTemplateFromRule(rule, dueDate)
  return {
    ...template,
    currency: row.currency,
  }
}

/**
 * Materializes every due occurrence of a rule up to `throughDate` (today by
 * default), advancing its calendar once and publishing the created
 * occurrences and rule calendar update as sync changes. Calling it again is
 * a no-op: existing natural keys resolve to canonical occurrences.
 */
export function materializeOccurrencesForRule(
  userId: string,
  ruleId: string,
  throughDate: string = todayUTC(),
): Effect.Effect<void, DatabaseError | RejectedCommandError, Database> {
  return transaction(
    Effect.gen(function* () {
      if (!isValidISODate(throughDate)) {
        return yield* Effect.fail(new RejectedCommandError('Fecha de materialización inválida.'))
      }
      const initialRule = yield* recurringRulesRepository.get(userId, ruleId)
      if (!initialRule) return
      const domainRule = domainRuleOf(initialRule)
      const { dueOccurrences, recurringRule: advanced } = advanceRecurringRule(
        domainRule,
        throughDate,
      )
      for (const dueDate of dueOccurrences) {
        const result = yield* pendingMovementsRepository.ensure(
          userId,
          occurrenceInputFromRule(domainRule, initialRule, dueDate),
        )
        if (result.created) {
          yield* recordSyncChange(userId, {
            entityType: 'pendingMovement',
            entityId: result.occurrence.id,
            changeType: 'create',
            payload: result.occurrence,
            audit: true,
          })
        }
      }

      const calendarChanged =
        advanced.lastExecutionDate !== initialRule.lastExecutionDate ||
        advanced.nextOccurrenceDate !== initialRule.nextRunDate
      if (dueOccurrences.length > 0 && calendarChanged) {
        const updated = yield* recurringRulesRepository.update(
          userId,
          ruleId,
          {
            lastExecutionDate: advanced.lastExecutionDate,
            nextRunDate: advanced.nextOccurrenceDate,
          },
          initialRule.version,
        )
        if (updated) {
          yield* recordSyncChange(userId, {
            entityType: 'recurringRule',
            entityId: ruleId,
            changeType: 'update',
            payload: updated,
            audit: true,
          })
        }
      }
    }),
  )
}
