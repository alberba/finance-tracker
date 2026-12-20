/**
 * Server-side recurring occurrence materialization (#656).
 *
 * The pure calendar lives in `src/domain/recurring/` and is shared with the
 * client. This module turns a stored rule plus a due date (or a cut-off date
 * for all its due occurrences) into occurrences through the idempotent
 * repository `ensure`, then records the resulting `recurringRule` /
 * `pendingMovement` sync changes in one transaction so clients receive them
 * through bootstrap and `/api/changes` without waiting for the app to open.
 */

import { Effect } from 'effect'
import { transaction, type Database, type DatabaseError } from '../../../db/database'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import type {
  CreatePendingMovementInput,
  PendingMovementRow,
} from '../../../db/repositories/pending-movements'
import * as recurringRulesRepository from '../../../db/repositories/recurring-rules'
import type { RecurringRuleRow } from '../../../db/repositories/recurring-rules'
import { carriesDestination } from '../../../domain/transactions/movement-types'
import { advanceRecurringRule, occurrenceTemplateFromRule } from '../../../domain/recurring/pending'
import { todayISO } from '../../../domain/recurring/occurrences'
import type {
  InvestmentSide,
  RecurringFrequency,
  RecurringRule,
  TransactionType,
} from '../../../scripts/types'
import { isValidISODate } from '../../../scripts/utils'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { recordSyncChange } from '../sync/record-change'

export interface MaterializedOccurrence {
  occurrence: PendingMovementRow
  created: boolean
}

export interface MaterializeOccurrencesResult {
  rule: RecurringRuleRow
  /** Every occurrence of the rule after materialization, canonical history included. */
  occurrences: PendingMovementRow[]
  /** Only the occurrences this call inserted. */
  created: PendingMovementRow[]
}

/** Maps a stored rule row to the shared domain calendar/template shape. */
function domainRuleOf(row: RecurringRuleRow): RecurringRule {
  return {
    id: row.id,
    type: row.type as TransactionType,
    accountId: row.accountId ?? '',
    ...(carriesDestination(row.type as TransactionType) && row.destinationAccountId
      ? { destinationAccountId: row.destinationAccountId }
      : {}),
    categoryId: row.categoryId,
    description: row.name,
    amount: row.amount,
    ...(row.instrumentId ? { instrumentId: row.instrumentId } : {}),
    ...(row.side ? { side: row.side as InvestmentSide } : {}),
    ...(row.units !== null ? { units: row.units } : {}),
    ...(row.unitPrice !== null ? { unitPrice: row.unitPrice } : {}),
    ...(row.fee !== null ? { fee: row.fee } : {}),
    ...(row.time ? { time: row.time } : {}),
    frequency: row.frequency as RecurringFrequency,
    interval: row.interval,
    startDate: row.startDate ?? '',
    endDate: row.endDate,
    active: row.status === 'active',
    lastExecutionDate: row.lastExecutionDate,
    nextOccurrenceDate: row.nextRunDate,
    ...(row.version !== undefined ? { version: row.version } : {}),
  }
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

function ensureForRuleEffect(
  userId: string,
  ruleId: string,
  dueDate: string,
): Effect.Effect<MaterializedOccurrence | undefined, DatabaseError, Database> {
  return Effect.gen(function* () {
    const rule = yield* recurringRulesRepository.get(userId, ruleId)
    if (!rule) return undefined
    const input = occurrenceInputFromRule(domainRuleOf(rule), rule, dueDate)
    return yield* pendingMovementsRepository.ensure(userId, input)
  })
}

/**
 * Ensures the occurrence of one rule for one exact due date, idempotently:
 * the same natural key resolves to the canonical occurrence and never inserts
 * a duplicate. The created occurrence is published as a sync change.
 */
export function ensureOccurrenceForDate(
  userId: string,
  ruleId: string,
  dueDate: string,
): Effect.Effect<
  MaterializedOccurrence | undefined,
  DatabaseError | RejectedCommandError,
  Database
> {
  return transaction(
    Effect.gen(function* () {
      if (!isValidISODate(dueDate)) {
        return yield* Effect.fail(new RejectedCommandError('Fecha de vencimiento inválida.'))
      }
      const result = yield* ensureForRuleEffect(userId, ruleId, dueDate)
      if (!result) return undefined
      if (result.created) {
        yield* recordSyncChange(userId, {
          entityType: 'pendingMovement',
          entityId: result.occurrence.id,
          changeType: 'create',
          payload: result.occurrence,
          audit: true,
        })
      }
      return result
    }),
  )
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
  throughDate: string = todayISO(),
): Effect.Effect<
  MaterializeOccurrencesResult | undefined,
  DatabaseError | RejectedCommandError,
  Database
> {
  return transaction(
    Effect.gen(function* () {
      if (!isValidISODate(throughDate)) {
        return yield* Effect.fail(new RejectedCommandError('Fecha de materialización inválida.'))
      }
      const initialRule = yield* recurringRulesRepository.get(userId, ruleId)
      if (!initialRule) return undefined
      const domainRule = domainRuleOf(initialRule)
      const { dueOccurrences, recurringRule: advanced } = advanceRecurringRule(
        domainRule,
        throughDate,
      )
      const created: PendingMovementRow[] = []
      for (const dueDate of dueOccurrences) {
        const result = yield* pendingMovementsRepository.ensure(
          userId,
          occurrenceInputFromRule(domainRule, initialRule, dueDate),
        )
        if (result.created) {
          created.push(result.occurrence)
          yield* recordSyncChange(userId, {
            entityType: 'pendingMovement',
            entityId: result.occurrence.id,
            changeType: 'create',
            payload: result.occurrence,
            audit: true,
          })
        }
      }

      let rule = initialRule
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
          rule = updated
          yield* recordSyncChange(userId, {
            entityType: 'recurringRule',
            entityId: ruleId,
            changeType: 'update',
            payload: rule,
            audit: true,
          })
        }
      }

      return {
        rule,
        occurrences: yield* pendingMovementsRepository.listByRule(userId, ruleId),
        created,
      }
    }),
  )
}
