import { computeInvestmentMovement } from '../investment/investment-movement'
import type {
  InvestmentSide,
  PendingMovement,
  RecurringRule,
  State,
  Transaction,
  TransactionType,
} from '../model'
import { asMonth, type Month } from '../../lib/month'
import { roundMoney } from '../../lib/money'
import { monthFromISO } from '../../lib/dates'
import { uid } from '../../lib/ids'
import {
  buildOccurrenceKey,
  getDueOccurrences,
  getNextRuleDate,
  nextOccurrenceDate,
} from './occurrences'
import { changedFields } from '../../lib/changed-fields'
import { addISODays } from '../reconciliation/dates'
import { carriesDestination, isTrade, isTransfer } from '../transactions/movement-types'

export interface PendingGenerationResult {
  pendingMovements: PendingMovement[]
  recurringRules: RecurringRule[]
  createdCount: number
}

export interface RecurringRuleTemplate extends Pick<
  RecurringRule,
  | 'id'
  | 'type'
  | 'accountId'
  | 'destinationAccountId'
  | 'categoryId'
  | 'description'
  | 'amount'
  | 'instrumentId'
  | 'side'
  | 'units'
  | 'unitPrice'
  | 'fee'
  | 'time'
> {
  /** Server rule rows carry their currency; client State rules inherit it from settings. */
  currency?: string
}

/**
 * The shared movement-template fields an occurrence of `rule` carries for a
 * due date (#656). Server materialization and the client calendar generator
 * both build occurrences from this one projection of the rule; only identity
 * and timestamps differ between the two writers.
 */
export function occurrenceTemplateFromRule(
  rule: RecurringRuleTemplate,
  occurrenceDate: string,
): {
  recurringRuleId: string
  dueDate: string
  type: TransactionType
  accountId: string
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
  currency?: string
  instrumentId?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
} {
  return {
    recurringRuleId: rule.id,
    dueDate: occurrenceDate,
    type: rule.type,
    accountId: rule.accountId,
    ...(rule.destinationAccountId ? { destinationAccountId: rule.destinationAccountId } : {}),
    categoryId: rule.categoryId,
    description: rule.description,
    amount: rule.amount,
    ...(rule.currency ? { currency: rule.currency } : {}),
    ...(rule.instrumentId ? { instrumentId: rule.instrumentId } : {}),
    ...(rule.side ? { side: rule.side } : {}),
    ...(rule.units !== undefined ? { units: rule.units } : {}),
    ...(rule.unitPrice !== undefined ? { unitPrice: rule.unitPrice } : {}),
    ...(rule.fee !== undefined ? { fee: rule.fee } : {}),
    ...(rule.time ? { time: rule.time } : {}),
  }
}

/**
 * Advances a rule's calendar to `today` for its due occurrences. Shared by
 * the client generator and the server materialization path so both compute
 * the same `lastExecutionDate` / `nextOccurrenceDate`.
 */
export function advanceRecurringRule(
  rule: RecurringRule,
  today: string,
): { dueOccurrences: string[]; recurringRule: RecurringRule } {
  const dueOccurrences = getDueOccurrences(rule, today)
  const latestDue = dueOccurrences[dueOccurrences.length - 1]
  const lastExecutionDate = latestDue || rule.lastExecutionDate
  const nextDate = rule.active
    ? latestDue
      ? nextOccurrenceDate(rule, latestDue)
      : getNextRuleDate(rule, today)
    : rule.nextOccurrenceDate

  return {
    dueOccurrences,
    recurringRule: {
      ...rule,
      lastExecutionDate,
      nextOccurrenceDate: rule.endDate && nextDate && nextDate > rule.endDate ? null : nextDate,
    },
  }
}

/**
 * A paused rule active again from `today`: what fell due during the pause counts as passed, as in
 * a subscription, and what falls due today is still generated.
 */
export function resumeRecurringRule(rule: RecurringRule, today: string): RecurringRule {
  return advanceRecurringRule({ ...rule, active: true }, addISODays(today, -1)).recurringRule
}

/** What the person decides when editing a rule; its type, its side and what it buys stay. */
export interface RecurringRuleEdit {
  description: string
  amount: number
  categoryId: string
  accountId: string
  destinationAccountId?: string
  frequency: RecurringRule['frequency']
  interval: number
  nextOccurrenceDate: string
}

/** The fields an edit changes; `null` units and price are taken off the rule. */
export type RecurringRuleChanges = Partial<
  Omit<RecurringRule, 'id' | 'type' | 'units' | 'unitPrice'> & { units: null; unitPrice: null }
>

/**
 * The fields of `rule` that `edit` changes, or null when it would leave it unusable. What it has
 * already generated stays as it is, so the next date comes after the last one. A new date or
 * frequency counts from that date: the day of the month is the one of `startDate`.
 */
export function recurringRuleChanges(
  rule: RecurringRule,
  edit: RecurringRuleEdit,
): RecurringRuleChanges | null {
  const { nextOccurrenceDate: next } = edit
  const wanted = {
    ...edit,
    description: edit.description.trim(),
    interval: Math.max(1, Math.floor(edit.interval || 1)),
    destinationAccountId: carriesDestination(rule.type) ? edit.destinationAccountId : undefined,
  }
  if (
    !wanted.description ||
    !(wanted.amount > 0) ||
    !wanted.categoryId ||
    !wanted.accountId ||
    !next ||
    (rule.lastExecutionDate && next <= rule.lastExecutionDate) ||
    !isValidSaving({ ...wanted, type: rule.type }) ||
    (isTrade(rule.type) && !wanted.destinationAccountId)
  ) {
    return null
  }
  const { patch } = changedFields({ ...wanted }, { ...rule })
  const changes: RecurringRuleChanges = patch
  if ('nextOccurrenceDate' in changes || 'frequency' in changes) changes.startDate = next
  if (rule.endDate && next > rule.endDate) changes.endDate = null
  if ('amount' in changes && (rule.units !== undefined || rule.unitPrice !== undefined)) {
    // They gave the amount it had: a purchase by amount gets them when it is confirmed.
    changes.units = null
    changes.unitPrice = null
  }
  return changes
}

/** `rule` with the fields an edit changed. */
export function withRuleChanges(rule: RecurringRule, changes: RecurringRuleChanges): RecurringRule {
  const { units, unitPrice, ...rest } = changes
  const edited = { ...rule, ...rest }
  if (units === null) delete edited.units
  if (unitPrice === null) delete edited.unitPrice
  return edited
}

export function generatePendingMovements(
  state: Pick<State, 'recurringRules' | 'pendingMovements'>,
  today: string,
): PendingGenerationResult {
  const pendingMovements = [...state.pendingMovements]
  const existingKeys = new Set(pendingMovements.map((item) => item.occurrenceKey))
  let createdCount = 0

  const recurringRules = state.recurringRules.map((rule) => {
    const { dueOccurrences, recurringRule } = advanceRecurringRule(rule, today)
    dueOccurrences.forEach((occurrenceDate) => {
      const occurrenceKey = buildOccurrenceKey(rule.id, occurrenceDate)
      if (existingKeys.has(occurrenceKey)) return

      pendingMovements.push(createPendingMovement(rule, occurrenceDate, occurrenceKey, today))
      existingKeys.add(occurrenceKey)
      createdCount += 1
    })
    return recurringRule
  })

  return { pendingMovements, recurringRules, createdCount }
}

function createPendingMovement(
  rule: RecurringRule,
  occurrenceDate: string,
  occurrenceKey: string,
  today: string,
): PendingMovement {
  const timestamp = `${today}T00:00:00.000Z`
  const template = occurrenceTemplateFromRule(rule, occurrenceDate)
  return {
    id: uid('pending'),
    occurrenceKey,
    ruleId: template.recurringRuleId,
    occurrenceDate: template.dueDate,
    type: template.type,
    accountId: template.accountId,
    ...(template.destinationAccountId
      ? { destinationAccountId: template.destinationAccountId }
      : {}),
    categoryId: template.categoryId,
    description: template.description,
    amount: template.amount,
    ...(template.instrumentId ? { instrumentId: template.instrumentId } : {}),
    ...(template.side ? { side: template.side } : {}),
    ...(template.units !== undefined ? { units: template.units } : {}),
    ...(template.unitPrice !== undefined ? { unitPrice: template.unitPrice } : {}),
    ...(template.fee !== undefined ? { fee: template.fee } : {}),
    ...(template.time ? { time: template.time } : {}),
    status: 'pending',
    createdAt: timestamp,
    updatedAt: timestamp,
    transactionId: null,
  }
}

/** An edit to a pending movement, as the confirmation panel sends it. */
export interface PendingMovementEdit {
  date: string
  /** Mes en el que cuenta el movimiento al confirmarse; `null` es el de la fecha. */
  accountingMonth?: Month | null
  accountId: string
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
  type?: TransactionType
  instrumentId?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
}

/**
 * The final fields of a pending movement after an edit. `amount` is the
 * unsigned figure the pending row shows; `signedAmount` is what the movement
 * records (an investment sale is negative).
 */
export interface ResolvedPendingEdit {
  type: TransactionType
  occurrenceDate: string
  /** Solo presente cuando difiere del mes de `occurrenceDate` (#573). */
  accountingMonth?: Month
  accountId: string
  destinationAccountId?: string
  categoryId: string | null
  description: string
  amount: number
  signedAmount: number
  instrumentId?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
}

/** Resolves an edit against the pending row, validating it like the panel does. */
export function resolvePendingEdit(
  pending: PendingMovement,
  edit: Partial<PendingMovementEdit>,
  currency: string,
): ResolvedPendingEdit | null {
  const type = edit.type ?? pending.type
  const investment = isTrade(type)
    ? computeInvestmentMovement({
        side: edit.side ?? pending.side ?? 'buy',
        symbol: '',
        units: edit.units ?? pending.units ?? 0,
        unitPrice: edit.unitPrice ?? pending.unitPrice ?? 0,
        fee: edit.fee ?? pending.fee ?? 0,
        currency,
      })
    : null
  const amount = investment
    ? Math.abs(investment.signedAmount)
    : roundMoney(edit.amount ?? pending.amount, currency)
  const occurrenceDate = edit.date ?? pending.occurrenceDate
  const accountingMonthCandidate =
    edit.accountingMonth === undefined ? pending.accountingMonth : edit.accountingMonth
  if (
    accountingMonthCandidate !== undefined &&
    accountingMonthCandidate !== null &&
    asMonth(accountingMonthCandidate) === null
  ) {
    return null
  }
  const accountingMonth =
    accountingMonthCandidate != null
      ? distinctAccountingMonth(occurrenceDate, accountingMonthCandidate)
      : undefined
  const fields: ResolvedPendingEdit = {
    type,
    occurrenceDate,
    ...(accountingMonth ? { accountingMonth } : {}),
    accountId: edit.accountId ?? pending.accountId,
    destinationAccountId: carriesDestination(type)
      ? (edit.destinationAccountId ?? pending.destinationAccountId)
      : undefined,
    categoryId: edit.categoryId ?? pending.categoryId,
    description: (edit.description ?? pending.description).trim(),
    amount,
    signedAmount: investment ? investment.signedAmount : amount,
    ...(investment
      ? {
          instrumentId: edit.instrumentId ?? pending.instrumentId,
          side: edit.side ?? pending.side ?? 'buy',
          units: investment.normalizedUnits,
          unitPrice: investment.normalizedUnitPrice,
          fee: investment.normalizedFee,
          time: (edit.time ?? pending.time)?.trim() || undefined,
        }
      : {}),
  }
  return isValidPendingEdit(fields) ? fields : null
}

export function isValidPendingEdit(fields: ResolvedPendingEdit): boolean {
  return Boolean(
    fields.occurrenceDate &&
    (fields.accountingMonth === undefined || asMonth(fields.accountingMonth) !== null) &&
    fields.accountId &&
    isValidSaving(fields) &&
    fields.categoryId &&
    fields.description &&
    fields.amount > 0 &&
    (!isTrade(fields.type) ||
      (fields.instrumentId &&
        fields.destinationAccountId &&
        (fields.units ?? 0) > 0 &&
        (fields.unitPrice ?? 0) > 0)),
  )
}

/**
 * El mes contable elegido, o ninguno si es el de la fecha: no se guarda lo
 * mismo dos veces. Es la única normalización del mes contable de un pendiente;
 * la comparten el dominio, los comandos de sync y la proyección.
 */
export function distinctAccountingMonth(
  occurrenceDate: string,
  candidate: number,
): Month | undefined {
  const month = asMonth(candidate)
  return month && month !== monthFromISO(occurrenceDate) ? month : undefined
}

/** A confirmation without edits keeps the pending row exactly as it is. */

export function confirmFieldsFromPending(pending: PendingMovement): ResolvedPendingEdit {
  const amount = Math.abs(pending.amount)
  const accountingMonth =
    pending.accountingMonth !== undefined
      ? distinctAccountingMonth(pending.occurrenceDate, pending.accountingMonth)
      : undefined
  return {
    type: pending.type,
    occurrenceDate: pending.occurrenceDate,
    ...(accountingMonth ? { accountingMonth } : {}),
    accountId: pending.accountId,
    destinationAccountId: carriesDestination(pending.type)
      ? pending.destinationAccountId
      : undefined,
    categoryId: pending.categoryId,
    description: pending.description.trim(),
    amount: pending.amount,
    signedAmount: isTrade(pending.type) && pending.side === 'sell' ? -amount : amount,
    instrumentId: pending.instrumentId,
    side: pending.side,
    units: pending.units,
    unitPrice: pending.unitPrice,
    fee: pending.fee,
    time: pending.time,
  }
}

/**
 * Projects the accepted edit onto the pending row, keeping its own timestamps. The date is the
 * caller's: confirming with another one dates the movement, not the occurrence.
 */
export function applyPendingEdit(
  current: PendingMovement,
  fields: ResolvedPendingEdit,
  updatedAt: string,
): void {
  current.type = fields.type
  if (fields.accountingMonth) current.accountingMonth = fields.accountingMonth
  else delete current.accountingMonth
  current.accountId = fields.accountId
  if (carriesDestination(fields.type) && fields.destinationAccountId) {
    current.destinationAccountId = fields.destinationAccountId
  } else {
    delete current.destinationAccountId
  }
  current.categoryId = fields.categoryId
  current.description = fields.description
  current.amount = fields.amount
  if (isTrade(fields.type)) {
    if (fields.instrumentId) current.instrumentId = fields.instrumentId
    if (fields.side) current.side = fields.side
    if (fields.units !== undefined) current.units = fields.units
    if (fields.unitPrice !== undefined) current.unitPrice = fields.unitPrice
    if (fields.fee !== undefined) current.fee = fields.fee
    if (fields.time) current.time = fields.time
    else delete current.time
  } else {
    clearInvestmentFields(current)
  }
  current.updatedAt = updatedAt
}

function clearInvestmentFields(target: {
  instrumentId?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
}): void {
  delete target.instrumentId
  delete target.side
  delete target.units
  delete target.unitPrice
  delete target.fee
  delete target.time
}

/** The movement a confirmed pending records, built from the decided fields. */
export function buildPendingTransaction(
  fields: ResolvedPendingEdit,
  transactionId: string,
  createdAt: string,
): Transaction {
  return {
    id: transactionId,
    date: fields.occurrenceDate,
    month: fields.accountingMonth ?? monthFromISO(fields.occurrenceDate) ?? 1,
    type: fields.type,
    accountId: fields.accountId,
    ...(fields.destinationAccountId ? { destinationAccountId: fields.destinationAccountId } : {}),
    categoryId: fields.categoryId,
    description: fields.description,
    amount: fields.signedAmount,
    ...(fields.instrumentId ? { instrumentId: fields.instrumentId } : {}),
    ...(fields.side ? { side: fields.side } : {}),
    ...(fields.units !== undefined ? { units: fields.units } : {}),
    ...(fields.unitPrice !== undefined ? { unitPrice: fields.unitPrice } : {}),
    ...(fields.fee !== undefined ? { fee: fields.fee } : {}),
    ...(fields.time ? { time: fields.time } : {}),
    declared: false,
    createdAt,
  }
}

/** A saving needs a destination different from its origin; other types ignore it. */
export function isValidSaving(input: {
  type: TransactionType
  accountId: string
  destinationAccountId?: string
}): boolean {
  return (
    !isTransfer(input.type) ||
    (Boolean(input.destinationAccountId) && input.destinationAccountId !== input.accountId)
  )
}
