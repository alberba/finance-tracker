/**
 * Pure reconciliation matcher (#662).
 *
 * Inputs are canonical provider-agnostic records and the user's occurrences
 * and movements; output is an explicit decision:
 * - unique high-confidence recurrence within the policy window -> link it;
 * - manual Movement match, multiple candidates or doubt -> review proposal;
 * - no candidate -> create a new imported Movement;
 * - unusable record -> incompatible with a reason.
 *
 * The occurrence window is ±policy.occurrenceWindowDays natural days, clamped
 * to the midpoint with adjacent occurrences of the same rule so one
 * operation date can never fall in two windows of that rule.
 */

import Decimal from 'decimal.js'
import { isTrade } from '../transactions/movement-types'
import { isValidISODate, isoDateFromDayNumber, isoDayNumber, localExecutionDateTime } from './dates'
import { DEFAULT_RECONCILIATION_POLICY, type ReconciliationPolicy } from './policy'
import {
  RECONCILIATION_REASONS,
  type ManualMovementCandidate,
  type ManualMovementProposal,
  type MatchProviderOperation,
  type ReconciliationMatchInput,
  type ReconciliationMatchResult,
  type ReconciliationProposal,
  type ReconciliationSide,
  type RecurringOccurrenceCandidate,
  type RecurringOccurrenceProposal,
} from './types'

export function normalizeReconciliationSymbol(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .toUpperCase()
}

export function localDateOfOperation(operation: MatchProviderOperation): string | null {
  return localExecutionDateTime(operation.executedAt, operation.timeZone)?.date ?? null
}

function isReconciliationSide(value: string | null | undefined): value is ReconciliationSide {
  return value === 'buy' || value === 'sell'
}

function parseDecimal(value: string | null | undefined): Decimal | null {
  if (value === null || value === undefined || String(value).trim() === '') return null
  try {
    const parsed = new Decimal(value)
    return parsed.isFinite() ? parsed : null
  } catch {
    return null
  }
}

/** Why an operation cannot be reconciled at all, or null when it can. */
export function incompatibilityReason(operation: MatchProviderOperation): string | null {
  if (!operation.accountId || !String(operation.accountId).trim()) {
    return 'Falta la cuenta local del registro externo.'
  }
  if (!localDateOfOperation(operation)) {
    return 'Falta una fecha de ejecución válida para el registro externo.'
  }
  if (!isReconciliationSide(operation.side)) {
    return 'El lado de la operación no es válido.'
  }
  if (!operation.currency || !String(operation.currency).trim()) {
    return 'Falta la moneda de la operación.'
  }
  if (
    (!operation.instrumentId || !String(operation.instrumentId).trim()) &&
    !normalizeReconciliationSymbol(operation.symbol)
  ) {
    return 'La operación necesita un instrumento o símbolo.'
  }
  for (const [reason, value] of [
    ['Falta la cantidad de la operación o no es un decimal válido.', operation.quantity],
    ['Falta el precio unitario de la operación o no es un decimal válido.', operation.unitPrice],
    ['Falta la comisión de la operación o no es un decimal válido.', operation.fee],
    ['Falta el importe de la operación o no es un decimal válido.', operation.amount],
  ] as const) {
    if (!parseDecimal(value)) return reason
  }
  return null
}

function instrumentsMatch(
  operation: Pick<MatchProviderOperation, 'instrumentId' | 'symbol'>,
  candidate: { instrumentId: string | null; symbol: string | null },
): boolean {
  const operationInstrument = operation.instrumentId?.trim() || null
  const candidateInstrument = candidate.instrumentId?.trim() || null
  if (operationInstrument && candidateInstrument) {
    return operationInstrument === candidateInstrument
  }
  const operationSymbol = normalizeReconciliationSymbol(operation.symbol)
  const candidateSymbol = normalizeReconciliationSymbol(candidate.symbol)
  return operationSymbol !== '' && operationSymbol === candidateSymbol
}

export interface OccurrenceWindow {
  start: string
  end: string
}

/**
 * Matching window for one occurrence due date, clamped so adjacent
 * occurrences of the same rule never share an execution date. The split
 * boundary belongs to the earlier occurrence.
 */
export function occurrenceMatchWindow(
  dueDate: string,
  adjacent: { previousDueDate?: string | null; nextDueDate?: string | null },
  policy: ReconciliationPolicy = DEFAULT_RECONCILIATION_POLICY,
): OccurrenceWindow {
  const due = isoDayNumber(dueDate)
  const radius = Math.max(0, Math.floor(policy.occurrenceWindowDays))
  let start = due - radius
  let end = due + radius
  if (adjacent.previousDueDate) {
    const previous = isoDayNumber(adjacent.previousDueDate)
    if (previous < due) start = Math.max(start, Math.floor((previous + due) / 2) + 1)
  }
  if (adjacent.nextDueDate) {
    const next = isoDayNumber(adjacent.nextDueDate)
    if (next > due) end = Math.min(end, Math.floor((due + next) / 2))
  }
  return {
    start: isoDateFromDayNumber(start),
    end: isoDateFromDayNumber(end),
  }
}

function occurrenceProposal(
  candidate: RecurringOccurrenceCandidate,
  distanceDays: number,
  side: ReconciliationSide,
): RecurringOccurrenceProposal {
  return {
    kind: 'recurringOccurrence',
    id: candidate.id,
    occurrenceId: candidate.id,
    ruleId: candidate.ruleId,
    dueDate: candidate.dueDate,
    distanceDays,
    transactionId: candidate.transactionId,
    accountId: candidate.accountId,
    instrumentId: candidate.instrumentId,
    symbol: candidate.symbol,
    side,
    plannedAmount: candidate.amount,
    description: candidate.description,
  }
}

function manualProposal(
  candidate: ManualMovementCandidate,
  side: ReconciliationSide,
): ManualMovementProposal {
  return {
    kind: 'manualMovement',
    id: candidate.id,
    transactionId: candidate.id,
    date: candidate.date,
    accountId: candidate.accountId,
    instrumentId: candidate.instrumentId,
    symbol: candidate.symbol,
    side,
    amount: candidate.amount,
    currency: candidate.currency,
    description: candidate.description,
  }
}

function withinManualAmountTolerance(
  operation: Pick<MatchProviderOperation, 'amount' | 'fee' | 'side'>,
  candidateAmount: number,
  policy: ReconciliationPolicy,
): boolean {
  const operationAmount = parseDecimal(operation.amount)
  if (!operationAmount) return false
  const magnitude = operationAmount.abs()
  const target = new Decimal(candidateAmount).abs()
  const tolerance = new Decimal(policy.manualAmountTolerance)
  const targets = [magnitude]
  if (policy.manualSaleGrossFeeTolerance && operation.side === 'sell') {
    const fee = parseDecimal(operation.fee)
    if (fee) targets.push(magnitude.plus(fee.times(2)))
  }
  return targets.some((allowed) => target.minus(allowed).abs().lte(tolerance))
}

/** What an operation and an occurrence are matched by, besides the date. */
type OccurrenceTrade = Pick<
  MatchProviderOperation,
  'accountId' | 'side' | 'instrumentId' | 'symbol'
>

function matchingOccurrences(
  operation: OccurrenceTrade,
  occurrences: readonly RecurringOccurrenceCandidate[],
  executedDate: string,
  policy: ReconciliationPolicy,
): RecurringOccurrenceProposal[] {
  if (!isReconciliationSide(operation.side)) return []
  const operationSide = operation.side
  const executedDay = isoDayNumber(executedDate)
  const byRule = new Map<string, RecurringOccurrenceCandidate[]>()
  for (const occurrence of occurrences) {
    if (!isValidISODate(occurrence.dueDate)) continue
    const key = occurrence.ruleId ?? `occurrence:${occurrence.id}`
    const list = byRule.get(key) ?? []
    list.push(occurrence)
    byRule.set(key, list)
  }
  const proposals: RecurringOccurrenceProposal[] = []
  for (const group of byRule.values()) {
    const dueDates = [...new Set(group.map((occurrence) => occurrence.dueDate))].sort()
    for (const occurrence of group) {
      if (occurrence.status !== 'pending' && occurrence.status !== 'confirmed') continue
      if (!isTrade(occurrence.type)) continue
      if (occurrence.accountId !== operation.accountId) continue
      if (occurrence.side !== operationSide) continue
      if (!instrumentsMatch(operation, occurrence)) continue
      const dueDay = isoDayNumber(occurrence.dueDate)
      const earlier = dueDates.filter((date) => isoDayNumber(date) < dueDay).at(-1) ?? null
      const later = dueDates.find((date) => isoDayNumber(date) > dueDay) ?? null
      const window = occurrenceMatchWindow(
        occurrence.dueDate,
        { previousDueDate: earlier, nextDueDate: later },
        policy,
      )
      if (executedDate < window.start || executedDate > window.end) continue
      proposals.push(occurrenceProposal(occurrence, Math.abs(executedDay - dueDay), operationSide))
    }
  }
  return proposals.sort(
    (left, right) =>
      left.dueDate.localeCompare(right.dueDate) ||
      left.distanceDays - right.distanceDays ||
      left.id.localeCompare(right.id),
  )
}

/** What a provider's trade is compared by, on the local day it was executed. */
export type ExecutedTrade = Pick<
  MatchProviderOperation,
  'accountId' | 'side' | 'instrumentId' | 'symbol' | 'fee' | 'amount' | 'currency'
> & { date: string }

/** Whether a trade written by hand is the one the provider executed. */
export function matchesManualMovement(
  operation: ExecutedTrade,
  candidate: Omit<ManualMovementCandidate, 'id' | 'externallyLinked' | 'occurrenceLinked'>,
  policy: ReconciliationPolicy = DEFAULT_RECONCILIATION_POLICY,
): boolean {
  const currencyOf = (value: string | null) =>
    String(value ?? '')
      .trim()
      .toUpperCase()
  return (
    isTrade(candidate.type) &&
    isReconciliationSide(candidate.side) &&
    candidate.side === operation.side &&
    candidate.accountId === operation.accountId &&
    instrumentsMatch(operation, candidate) &&
    candidate.date === operation.date &&
    currencyOf(candidate.currency) === currencyOf(operation.currency) &&
    withinManualAmountTolerance(operation, candidate.amount, policy)
  )
}

function matchingManualMovements(
  input: ReconciliationMatchInput,
  executedDate: string,
  policy: ReconciliationPolicy,
): ManualMovementProposal[] {
  const operation = input.operation
  if (!isReconciliationSide(operation.side)) return []
  const operationSide = operation.side
  const proposals: ManualMovementProposal[] = []
  for (const candidate of input.manualMovements) {
    if (candidate.externallyLinked || candidate.occurrenceLinked) continue
    if (!matchesManualMovement({ ...operation, date: executedDate }, candidate, policy)) continue
    proposals.push(manualProposal(candidate, operationSide))
  }
  return proposals.sort(
    (left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id),
  )
}

/** Pure decision for one canonical external record. */
export function matchProviderOperation(
  input: ReconciliationMatchInput,
  policy: ReconciliationPolicy = DEFAULT_RECONCILIATION_POLICY,
): ReconciliationMatchResult {
  const reason = incompatibilityReason(input.operation)
  if (reason) return { kind: 'incompatible', reason }
  const executedDate = localDateOfOperation(input.operation)
  if (!executedDate) {
    return { kind: 'incompatible', reason: 'Falta una fecha de ejecución válida.' }
  }
  const occurrences = matchingOccurrences(input.operation, input.occurrences, executedDate, policy)
  const manualMovements = matchingManualMovements(input, executedDate, policy)
  const proposals: ReconciliationProposal[] = [...occurrences, ...manualMovements]
  if (occurrences.length === 1 && manualMovements.length === 0) {
    return { kind: 'link_occurrence', proposal: occurrences[0], proposals }
  }
  if (occurrences.length === 0 && manualMovements.length === 0) {
    return { kind: 'create' }
  }
  if (occurrences.length === 0) {
    return {
      kind: 'review',
      reason: RECONCILIATION_REASONS.manualMovement,
      proposals,
    }
  }
  return { kind: 'review', reason: RECONCILIATION_REASONS.ambiguous, proposals }
}

/** Whether a trade executed on `date` may be the one this open occurrence plans. */
export function mayFulfilOccurrence(
  trade: OccurrenceTrade & { date: string },
  occurrenceId: string,
  occurrences: readonly RecurringOccurrenceCandidate[],
  policy: ReconciliationPolicy = DEFAULT_RECONCILIATION_POLICY,
): boolean {
  return matchingOccurrences(trade, occurrences, trade.date, policy).some(
    (proposal) => proposal.occurrenceId === occurrenceId && !proposal.transactionId,
  )
}

/** A Movement a provider brought that fulfils no occurrence, with its external record. */
export interface ImportedMovement {
  transactionId: string
  operation: MatchProviderOperation
}

/**
 * The open occurrences that an already imported Movement fulfils: it arrived before they existed,
 * so nothing was there to match it with. Only one executed on the due date is taken at once. One of
 * another day could be an extra purchase with the planned one still to come: it waits until the
 * occurrence's window is over, and has to be the only one in it.
 */
export function importedForOccurrences(
  imports: readonly ImportedMovement[],
  occurrences: readonly RecurringOccurrenceCandidate[],
  today: string,
  policy: ReconciliationPolicy = DEFAULT_RECONCILIATION_POLICY,
): { occurrenceId: string; transactionId: string }[] {
  const openDays = occurrences
    .filter((row) => row.status === 'pending' && isTrade(row.type) && isValidISODate(row.dueDate))
    .map((row) => isoDayNumber(row.dueDate))
  const byOccurrence = new Map<string, { transactionId: string; distanceDays: number }[]>()
  const dueDates = new Map<string, string>()
  for (const { transactionId, operation } of imports) {
    const date = localDateOfOperation(operation)
    if (!date) continue
    const day = isoDayNumber(date)
    if (!openDays.some((due) => Math.abs(due - day) <= policy.occurrenceWindowDays)) continue
    const match = matchProviderOperation({ operation, occurrences, manualMovements: [] }, policy)
    if (match.kind !== 'link_occurrence' || match.proposal.transactionId) continue
    const { occurrenceId, dueDate, distanceDays } = match.proposal
    dueDates.set(occurrenceId, dueDate)
    const found = byOccurrence.get(occurrenceId) ?? []
    byOccurrence.set(occurrenceId, [...found, { transactionId, distanceDays }])
  }
  return [...byOccurrence].flatMap(([occurrenceId, found]) => {
    const sameDay = found.filter(({ distanceDays }) => distanceDays === 0)
    const over =
      isoDayNumber(today) - isoDayNumber(dueDates.get(occurrenceId)!) > policy.occurrenceWindowDays
    const candidates = sameDay.length > 0 ? sameDay : over ? found : []
    return candidates.length === 1
      ? [{ occurrenceId, transactionId: candidates[0].transactionId }]
      : []
  })
}
