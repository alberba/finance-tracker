/**
 * Shared server mapping from a stored `recurring_rules` row to the domain
 * rule shape the pure calendar/template helpers consume (#656/#657).
 */

import type { RecurringRuleRow } from '../../../db/repositories/recurring-rules'
import { carriesDestination } from '../../../domain/transactions/movement-types'
import type {
  InvestmentSide,
  RecurringFrequency,
  RecurringRule,
  TransactionType,
} from '../../../scripts/types'

export function domainRuleOf(row: RecurringRuleRow): RecurringRule {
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
