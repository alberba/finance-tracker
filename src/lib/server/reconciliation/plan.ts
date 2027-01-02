/**
 * What to do with one external record, decided without touching the database.
 *
 * The preview describes the plan and the import applies it, each from its own
 * reading: the data may have changed between both, so a plan is never kept.
 */

import Decimal from 'decimal.js'

import type { AccountRow } from '../../../db/repositories/accounts'
import type {
  IntegrationConnectionRow,
  MovementLinkRow,
  ProviderOperationRow,
} from '../../../db/repositories/integrations'
import type { PendingMovementRow } from '../../../db/repositories/pending-movements'
import type {
  InvestmentTradeDetailRow,
  MovementOperationInput,
  TransactionRow,
  UpdateProviderFinancialsInput,
} from '../../../db/repositories/transactions'
import {
  localExecutionDateTime,
  normalizeReconciliationSymbol,
  type ReconciliationProposal,
  type RecurringOccurrenceProposal,
} from '../../../domain/reconciliation'
import type {
  ProviderOperationCompatibility,
  ProviderOperationSide,
} from '../../../domain/integrations/types'

export type ReconciliationDecision =
  | { kind: 'automatic' }
  | { kind: 'create' }
  | { kind: 'linkOccurrence'; occurrenceId: string }
  | { kind: 'linkMovement'; transactionId: string }

export type ReconciledMovement = TransactionRow & {
  tradeDetail: InvestmentTradeDetailRow | null
}

export interface OperationFields {
  executedAt: string | null
  timeZone: string | null
  side: ProviderOperationSide | null
  instrumentId: string | null
  symbol: string | null
  quantity: string | null
  unitPrice: string | null
  fee: string | null
  amount: string | null
  currency: string | null
}

export interface NormalizedInput {
  fields: OperationFields
  adapterCompatibility: ProviderOperationCompatibility
  adapterReason: string | null
  invalidDecimal: boolean
}

export interface Resolution {
  fields: OperationFields
  incompatibleReason: string | null
  reviewReason: string | null
}

/** What the record asks for by itself, before looking at what is stored about it. */
export type Evaluation =
  | { kind: 'incompatible'; reason: string; proposals: [] }
  | { kind: 'review'; reason: string; proposals: ReconciliationProposal[] }
  | {
      kind: 'link_occurrence'
      reason: null
      proposal: RecurringOccurrenceProposal
      proposals: ReconciliationProposal[]
    }
  | { kind: 'create'; reason: null; proposals: [] }

/** The person's data that the rules look at. */
export interface PlanningContext {
  accountsById: Map<string, AccountRow>
  occurrencesById: Map<string, PendingMovementRow>
  transactionsById: Map<string, TransactionRow>
  detailsByTransactionId: Map<string, InvestmentTradeDetailRow>
  linksByTransactionId: Map<string, MovementLinkRow>
}

export interface ReconciliationReading {
  connection: IntegrationConnectionRow
  context: PlanningContext
  normalized: NormalizedInput
  resolution: Resolution
  evaluation: Evaluation
  /** The stored record, its link and the linked Movement, when they exist. */
  operation: ProviderOperationRow | undefined
  link: MovementLinkRow | undefined
  movement: ReconciledMovement | undefined
}

/** A stored record with the Movement it is linked to. */
export interface LinkedRecord {
  operation: ProviderOperationRow
  link: MovementLinkRow
  movement: ReconciledMovement
}

export type ReconciliationPlan =
  /** Linked, and the reading asks for nothing new. */
  | { kind: 'linkedUnchanged'; linked: LinkedRecord }
  | { kind: 'updateLinked'; linked: LinkedRecord; financials: UpdateProviderFinancialsInput }
  | { kind: 'reviewLinked'; linked: LinkedRecord; reason: string }
  /** The person keeps the linked Movement as it is; `reason` is the one they saw in the inbox. */
  | { kind: 'keepLinked'; linked: LinkedRecord; reason: string }
  /** Already waiting in the inbox for this same reading. */
  | {
      kind: 'reviewUnchanged'
      operation: ProviderOperationRow
      reason: string
      proposals: ReconciliationProposal[]
    }
  | { kind: 'review'; reason: string; proposals: ReconciliationProposal[] }
  | { kind: 'incompatible'; reason: string }
  | {
      kind: 'linkOccurrence'
      proposal: RecurringOccurrenceProposal
      explicit: boolean
      /** Movements written by hand that the decision says are not this record. */
      notImported: string[]
    }
  | { kind: 'linkMovement'; transactionId: string }
  | {
      kind: 'create'
      accountId: string
      destinationAccountId: string
      instrumentId: string
      notImported: string[]
      /** Occurrences that the decision says are not this record. */
      declinedOccurrences: string[]
    }
  | { kind: 'reject'; message: string }

export function cleanText(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text === '' ? null : text
}

function sameField(left: string | null | undefined, right: string | null | undefined): boolean {
  return (left ?? null) === (right ?? null)
}

export function providerFieldsChanged(
  existing: ProviderOperationRow,
  fields: OperationFields,
): boolean {
  return (
    !sameField(existing.executedAt, fields.executedAt) ||
    !sameField(existing.timeZone, fields.timeZone) ||
    !sameField(existing.side, fields.side) ||
    !sameField(existing.instrumentId, fields.instrumentId) ||
    normalizeReconciliationSymbol(existing.symbol) !==
      normalizeReconciliationSymbol(fields.symbol) ||
    !sameField(existing.quantity, fields.quantity) ||
    !sameField(existing.unitPrice, fields.unitPrice) ||
    !sameField(existing.fee, fields.fee) ||
    !sameField(existing.amount, fields.amount) ||
    cleanText(existing.currency)?.toUpperCase() !== cleanText(fields.currency)?.toUpperCase()
  )
}

function isCorrection(
  existing: ProviderOperationRow,
  normalized: NormalizedInput,
  fields: OperationFields,
): boolean {
  if (providerFieldsChanged(existing, fields)) return true
  if (normalized.adapterCompatibility === 'compatible') return false
  return (
    existing.compatibility !== normalized.adapterCompatibility ||
    (existing.compatibilityReason ?? null) !== normalized.adapterReason
  )
}

export function providerFinancials(
  fields: OperationFields,
  instrumentId: string,
): UpdateProviderFinancialsInput | null {
  if (!instrumentId) return null
  if (fields.side !== 'buy' && fields.side !== 'sell') return null
  if (!fields.quantity || !fields.unitPrice || !fields.fee || !fields.amount || !fields.currency) {
    return null
  }
  const local = localExecutionDateTime(fields.executedAt, fields.timeZone)
  if (!local) return null
  let units: number
  let unitPrice: number
  let fee: number
  let amountMagnitude: number
  try {
    units = Number(new Decimal(fields.quantity))
    unitPrice = Number(new Decimal(fields.unitPrice))
    fee = Number(new Decimal(fields.fee))
    amountMagnitude = Math.abs(Number(new Decimal(fields.amount)))
  } catch {
    return null
  }
  if (![units, unitPrice, fee, amountMagnitude].every(Number.isFinite)) return null
  const amount = fields.side === 'sell' ? -amountMagnitude : amountMagnitude
  const operation: MovementOperationInput = {
    instrumentId,
    side: fields.side,
    units,
    unitPrice,
    fee,
    // The provider's record replaces the whole operation.
    exchange: null,
  }
  return {
    date: local.date,
    time: local.time,
    amount,
    currency: fields.currency,
    operation,
  }
}

function resolveDestinationAccount(
  context: PlanningContext,
  connection: IntegrationConnectionRow,
  instrumentId: string | null,
): string | null {
  const configuredId = connection.accountId
  const configured = configuredId ? context.accountsById.get(configuredId) : undefined
  if (configured?.kind === 'investment') return configured.id
  if (instrumentId) {
    const held = [...context.transactionsById.values()]
      .filter((transaction) => {
        const detail = context.detailsByTransactionId.get(transaction.id)
        const destination = transaction.destinationAccountId
          ? context.accountsById.get(transaction.destinationAccountId)
          : undefined
        return (
          detail?.instrumentId === instrumentId &&
          destination?.kind === 'investment' &&
          Boolean(transaction.destinationAccountId)
        )
      })
      .sort((left, right) => right.date.localeCompare(left.date))
    if (held[0]?.destinationAccountId) return held[0].destinationAccountId
  }
  const investments = [...context.accountsById.values()].filter(
    (account) => account.kind === 'investment' && !account.isArchived,
  )
  const sameName = investments.find(
    (account) =>
      account.name.trim().toLowerCase() ===
      String(configured?.name ?? '')
        .trim()
        .toLowerCase(),
  )
  if (sameName) return sameName.id
  if (investments.length === 1) return investments[0].id
  return null
}

function occurrenceLinkConflictReason(
  context: PlanningContext,
  occurrenceId: string,
  operationId: string | undefined,
): string | null {
  const occurrence = context.occurrencesById.get(occurrenceId)
  if (!occurrence) return 'La ocurrencia ya no está disponible.'
  if (occurrence.transactionId) {
    const link = context.linksByTransactionId.get(occurrence.transactionId)
    if (link && link.providerOperationId !== operationId) {
      return 'El movimiento de la ocurrencia ya está vinculado a otro registro externo.'
    }
  } else if (
    !occurrence.accountId ||
    !occurrence.destinationAccountId ||
    !occurrence.instrumentId
  ) {
    return 'La ocurrencia no tiene una plantilla completa para crear el movimiento.'
  }
  return null
}

function decisionMatchesExistingLink(
  decision: ReconciliationDecision,
  link: MovementLinkRow,
  context: PlanningContext,
): boolean {
  switch (decision.kind) {
    case 'automatic':
    case 'create':
      return true
    case 'linkMovement':
      return decision.transactionId === link.transactionId
    case 'linkOccurrence': {
      const occurrence = context.occurrencesById.get(decision.occurrenceId)
      return occurrence?.transactionId === link.transactionId
    }
  }
}

/**
 * What a new reading of an already linked record asks for. A linked row stored
 * as `incompatible` is one whose Movement the person kept from the inbox: it
 * stays settled while the provider's values and the reason are the ones they saw.
 */
function planLinkedRecord(
  { context, normalized, resolution, evaluation }: ReconciliationReading,
  operation: ProviderOperationRow,
  link: MovementLinkRow,
  movement: ReconciledMovement | undefined,
  decision: ReconciliationDecision,
): ReconciliationPlan {
  if (!decisionMatchesExistingLink(decision, link, context)) {
    return {
      kind: 'reject',
      message: 'El registro externo ya está vinculado a otro movimiento.',
    }
  }
  if (!movement) return { kind: 'reject', message: 'El movimiento vinculado ya no existe.' }
  const linked = { operation, link, movement }
  const unchanged = !providerFieldsChanged(operation, resolution.fields)
  if (
    unchanged &&
    operation.compatibility === 'compatible' &&
    normalized.adapterCompatibility === 'compatible'
  ) {
    return { kind: 'linkedUnchanged', linked }
  }
  const instrumentId = movement.tradeDetail?.instrumentId ?? resolution.fields.instrumentId
  const financials = instrumentId ? providerFinancials(resolution.fields, instrumentId) : null
  const doubt =
    (evaluation.kind === 'incompatible' ? evaluation.reason : null) ??
    resolution.reviewReason ??
    (instrumentId ? null : 'El movimiento vinculado necesita su instrumento local.')
  if (doubt === null && financials) return { kind: 'updateLinked', linked, financials }
  const reason = doubt ?? 'Los valores de la operación están fuera de rango.'
  if (
    unchanged &&
    operation.compatibility === 'incompatible' &&
    operation.compatibilityReason === reason
  ) {
    return { kind: 'linkedUnchanged', linked }
  }
  if (decision.kind === 'automatic') return { kind: 'reviewLinked', linked, reason }
  const seenReason =
    operation.compatibility === 'pending_review' ? operation.compatibilityReason : null
  return { kind: 'keepLinked', linked, reason: seenReason ?? reason }
}

function findOccurrenceProposal(
  proposals: readonly ReconciliationProposal[],
  occurrenceId: string,
): RecurringOccurrenceProposal | undefined {
  return proposals.find(
    (proposal): proposal is RecurringOccurrenceProposal =>
      proposal.kind === 'recurringOccurrence' && proposal.occurrenceId === occurrenceId,
  )
}

export function findManualProposal(
  proposals: readonly ReconciliationProposal[],
  transactionId: string,
): ReconciliationProposal | undefined {
  return proposals.find(
    (proposal) => proposal.kind === 'manualMovement' && proposal.transactionId === transactionId,
  )
}

function manualMovementsIn(proposals: readonly ReconciliationProposal[]): string[] {
  return proposals.flatMap((proposal) =>
    proposal.kind === 'manualMovement' ? [proposal.transactionId] : [],
  )
}

function planOccurrenceLink(
  { context, operation, evaluation }: ReconciliationReading,
  proposal: RecurringOccurrenceProposal,
  explicit: boolean,
): ReconciliationPlan {
  const conflict = occurrenceLinkConflictReason(context, proposal.occurrenceId, operation?.id)
  if (conflict) {
    return explicit
      ? { kind: 'reject', message: conflict }
      : { kind: 'review', reason: conflict, proposals: evaluation.proposals }
  }
  return {
    kind: 'linkOccurrence',
    proposal,
    explicit,
    notImported: explicit ? manualMovementsIn(evaluation.proposals) : [],
  }
}

function planCreation(
  { connection, context, resolution, evaluation }: ReconciliationReading,
  explicit: boolean,
): ReconciliationPlan {
  const { instrumentId } = resolution.fields
  if (!instrumentId) {
    return { kind: 'reject', message: 'La operación necesita un instrumento del catálogo.' }
  }
  const destinationAccountId = resolveDestinationAccount(context, connection, instrumentId)
  if (!destinationAccountId) {
    const reason = 'No hay una cuenta de inversión disponible para registrar la operación.'
    return explicit ? { kind: 'reject', message: reason } : { kind: 'incompatible', reason }
  }
  if (!connection.accountId) {
    return { kind: 'reject', message: 'La conexión no tiene una cuenta local disponible.' }
  }
  return {
    kind: 'create',
    accountId: connection.accountId,
    destinationAccountId,
    instrumentId,
    notImported: explicit ? manualMovementsIn(evaluation.proposals) : [],
    declinedOccurrences: explicit
      ? evaluation.proposals.flatMap((proposal) =>
          proposal.kind === 'recurringOccurrence' ? [proposal.occurrenceId] : [],
        )
      : [],
  }
}

export function planReconciliation(
  reading: ReconciliationReading,
  decision: ReconciliationDecision,
): ReconciliationPlan {
  const { operation, link, movement, evaluation } = reading
  if (operation && link) return planLinkedRecord(reading, operation, link, movement, decision)

  // A stored `incompatible` is never final by itself: the adapter declares its
  // own incompatibilities on every read, and a local cause (no investment
  // account, no Instrument…) may be solved since the last one.
  if (
    decision.kind === 'automatic' &&
    operation?.compatibility === 'pending_review' &&
    !isCorrection(operation, reading.normalized, reading.resolution.fields)
  ) {
    return {
      kind: 'reviewUnchanged',
      operation,
      reason:
        operation.compatibilityReason ?? evaluation.reason ?? 'Operación pendiente de revisión.',
      proposals: evaluation.proposals,
    }
  }
  if (evaluation.kind === 'incompatible') {
    return { kind: 'incompatible', reason: evaluation.reason }
  }

  switch (decision.kind) {
    case 'automatic':
      if (evaluation.kind === 'review') {
        return { kind: 'review', reason: evaluation.reason, proposals: evaluation.proposals }
      }
      return evaluation.kind === 'link_occurrence'
        ? planOccurrenceLink(reading, evaluation.proposal, false)
        : planCreation(reading, false)
    case 'linkOccurrence': {
      const proposal = findOccurrenceProposal(evaluation.proposals, decision.occurrenceId)
      return proposal
        ? planOccurrenceLink(reading, proposal, true)
        : {
            kind: 'reject',
            message: 'La ocurrencia indicada no es un candidato válido para este registro externo.',
          }
    }
    case 'linkMovement':
      return findManualProposal(evaluation.proposals, decision.transactionId)
        ? { kind: 'linkMovement', transactionId: decision.transactionId }
        : {
            kind: 'reject',
            message: 'El movimiento indicado no es un candidato válido para este registro externo.',
          }
    case 'create':
      return planCreation(reading, true)
  }
}
