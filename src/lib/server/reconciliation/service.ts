/**
 * Provider-agnostic reconciliation application service (#662).
 *
 * Receives one normalized external record, computes candidates with the pure
 * domain matcher and applies an idempotent decision inside one database
 * transaction:
 * - a unique high-confidence recurring occurrence is linked to its Movement
 *   (created, or reused when the occurrence was already confirmed);
 * - a manual Movement candidate, ambiguity or doubt stays in review;
 * - no candidate creates a normal imported Movement;
 * - unusable records are stored as incompatible with a reason.
 *
 * All writes and sync changes share the transaction, publish the final row
 * versions and rely on the model's unique constraints (provider operation
 * per connection/external id, 1:1 movement links, one occurrence per
 * movement). Reapplying the same record returns the existing decision without
 * duplicating rows or changes. Corrections update only provider-governed
 * Movement fields and preserve local metadata; an incompatible correction
 * moves to review without breaking the link.
 *
 * Preview, confirmation and incremental sync call this same module. Occurs
 * materialization is the caller's boundary (#656 server service); occurrence
 * fulfilment inside this service goes through #657's canonical resolver so
 * command, confirm and provider paths leave the same occurrence+Movement rows
 * and changes.
 */

import Decimal from 'decimal.js'
import { Effect } from 'effect'

import { Database, DatabaseError, transaction } from '../../../db/database'
import * as accountsRepository from '../../../db/repositories/accounts'
import type { AccountRow } from '../../../db/repositories/accounts'
import * as integrationsRepository from '../../../db/repositories/integrations'
import type {
  IntegrationConnectionRow,
  MovementLinkRow,
  ProviderOperationRow,
} from '../../../db/repositories/integrations'
import * as marketRepository from '../../../db/repositories/market'
import type { MarketInstrumentRow } from '../../../db/repositories/market'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import type { PendingMovementRow } from '../../../db/repositories/pending-movements'
import { RejectedCommandError } from '../../../db/repositories/shared'
import * as transactionsRepository from '../../../db/repositories/transactions'
import type {
  InvestmentTradeDetailRow,
  MovementOperationInput,
  TransactionRow,
  UpdateProviderFinancialsInput,
} from '../../../db/repositories/transactions'
import {
  LINK_REASON,
  RECONCILIATION_REASONS,
  importedForOccurrences,
  isUnclaimedImport,
  localDateOfOperation,
  matchesManualMovement,
  mayFulfilOccurrence,
  mergedDescription,
  localExecutionDateTime,
  matchProviderOperation,
  normalizeReconciliationSymbol,
  type ManualMovementCandidate,
  type MatchProviderOperation,
  type ReconciliationProposal,
  type RecurringOccurrenceCandidate,
  type RecurringOccurrenceProposal,
} from '../../../domain/reconciliation'
import { todayUTC } from '../../../domain/recurring/occurrences'
import { isTrade } from '../../../domain/transactions/movement-types'
import type {
  ProviderOperationCompatibility,
  ProviderOperationSide,
  ReconciliationLinkedMovement,
} from '../../integration-types'
import { flattenOperation, nestOperation, tradeDetailOf } from '../../operation'
import { toCanonicalDecimal, toMinorUnits, toUnitPriceDecimal } from '../../money'
import { recordReadOnlyChanges, type ReadOnlyChangeInput } from '../sync/read-only-changes'
import { recordSyncChange } from '../sync/record-change'
import { resolveOccurrenceWithinTransaction } from '../recurring/resolve-occurrence'
import { fulfilDelivery, mergeDeliveries, queueImportedTrade } from '../stockevents-deliveries'

export interface ReconcileProviderOperationInput {
  connectionId: string
  provider: string
  externalId: string
  executedAt?: string | null
  timeZone?: string | null
  side?: ProviderOperationSide | null
  instrumentId?: string | null
  symbol?: string | null
  quantity?: string | number | null
  unitPrice?: string | number | null
  fee?: string | number | null
  amount?: string | number | null
  currency?: string | null
  /** Adapter-declared compatibility; defaults to `compatible`. */
  compatibility?: ProviderOperationCompatibility
  compatibilityReason?: string | null
}

export type ReconciliationDecision =
  | { kind: 'automatic' }
  | { kind: 'create' }
  | { kind: 'linkOccurrence'; occurrenceId: string }
  | { kind: 'linkMovement'; transactionId: string }

export interface ReconcileOptions {
  /** Explicit resolution for preview/review flows; omitted means automatic policy. */
  decision?: ReconciliationDecision
}

export type ReconciledMovement = TransactionRow & {
  tradeDetail: InvestmentTradeDetailRow | null
}

export type ReconciliationOutcome = 'proposal' | 'linked' | 'created' | 'review' | 'incompatible'

export interface ReconciliationResult {
  outcome: ReconciliationOutcome
  proposals: ReconciliationProposal[]
  reason: string | null
  operation?: ProviderOperationRow
  link?: MovementLinkRow
  movement?: ReconciledMovement
  occurrence?: PendingMovementRow
  /** Revision of the last sync change written by this call, when it changed something. */
  revision?: number
  /** True when an existing linked Movement's provider financial fields were updated. */
  movementUpdated?: boolean
  /** For the proposal (preview) output: the decision the policy would apply. */
  suggestion?: 'linked' | 'link_occurrence' | 'create' | 'review' | 'incompatible'
}

interface OperationFields {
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

interface NormalizedInput {
  fields: OperationFields
  adapterCompatibility: ProviderOperationCompatibility
  adapterReason: string | null
  invalidDecimal: boolean
}

interface Resolution {
  fields: OperationFields
  incompatibleReason: string | null
  reviewReason: string | null
}

interface Evaluation {
  fields: OperationFields
  kind: 'incompatible' | 'link_occurrence' | 'create' | 'review'
  reason: string | null
  proposals: ReconciliationProposal[]
  proposal?: RecurringOccurrenceProposal
}

interface ReconciliationContext {
  accountsById: Map<string, AccountRow>
  instrumentsById: Map<string, MarketInstrumentRow>
  instrumentsBySymbol: Map<string, MarketInstrumentRow[]>
  instrumentsByQuoteSymbol: Map<string, MarketInstrumentRow[]>
  occurrencesById: Map<string, PendingMovementRow>
  occurrenceByTransactionId: Map<string, PendingMovementRow>
  transactionsById: Map<string, TransactionRow>
  detailsByTransactionId: Map<string, InvestmentTradeDetailRow>
  linksByTransactionId: Map<string, MovementLinkRow>
  matcherOccurrences: RecurringOccurrenceCandidate[]
  matcherManualMovements: ManualMovementCandidate[]
}

interface ReconciliationReading {
  connection: IntegrationConnectionRow
  context: ReconciliationContext
  normalized: NormalizedInput
  resolution: Resolution
  evaluation: Evaluation
  /** The stored record, its link and the linked Movement, when they exist. */
  operation: ProviderOperationRow | undefined
  link: MovementLinkRow | undefined
  movement: ReconciledMovement | undefined
}

interface ReconcileScope {
  userId: string
  input: ReconcileProviderOperationInput
  connection: IntegrationConnectionRow
  context: ReconciliationContext
  fields: OperationFields
  readOnlyChanges: ReadOnlyChangeInput[]
  revision?: number
}

interface OperationState {
  fields: OperationFields
  compatibility: ProviderOperationCompatibility
  reason: string | null
}

interface AppliedLink {
  outcome: 'created' | 'linked'
  link: MovementLinkRow
  movement: ReconciledMovement
  occurrence?: PendingMovementRow
  movementUpdated: boolean
}

function cleanText(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text === '' ? null : text
}

function canonicalDecimal(
  value: string | number | null | undefined,
  mode: 'unitPrice' | 'exact',
): { value: string | null; invalid: boolean } {
  if (value === null || value === undefined) return { value: null, invalid: false }
  if (typeof value === 'string' && value.trim() === '') return { value: null, invalid: false }
  try {
    return {
      value: mode === 'unitPrice' ? toUnitPriceDecimal(value) : toCanonicalDecimal(value),
      invalid: false,
    }
  } catch {
    return { value: null, invalid: true }
  }
}

function normalizeInput(input: ReconcileProviderOperationInput): NormalizedInput {
  const rawCompatibility = input.compatibility ?? 'compatible'
  const adapterCompatibility: ProviderOperationCompatibility =
    rawCompatibility === 'incompatible' || rawCompatibility === 'pending_review'
      ? rawCompatibility
      : 'compatible'
  const adapterReason =
    cleanText(input.compatibilityReason) ??
    (adapterCompatibility === 'incompatible'
      ? 'Operación incompatible.'
      : adapterCompatibility === 'pending_review'
        ? 'Operación pendiente de revisión.'
        : null)
  const quantity = canonicalDecimal(input.quantity, 'exact')
  const unitPrice = canonicalDecimal(input.unitPrice, 'unitPrice')
  const fee = canonicalDecimal(input.fee, 'exact')
  const amount = canonicalDecimal(input.amount, 'exact')
  const rawSide = cleanText(input.side)
  const side: ProviderOperationSide | null =
    rawSide === 'buy' || rawSide === 'sell' ? rawSide : null
  return {
    fields: {
      executedAt: cleanText(input.executedAt),
      timeZone: cleanText(input.timeZone),
      side,
      instrumentId: cleanText(input.instrumentId),
      symbol: cleanText(input.symbol)?.toUpperCase() ?? null,
      quantity: quantity.value,
      unitPrice: unitPrice.value,
      fee: fee.value,
      amount: amount.value,
      currency: cleanText(input.currency)?.toUpperCase() ?? null,
    },
    adapterCompatibility,
    adapterReason,
    invalidDecimal: quantity.invalid || unitPrice.invalid || fee.invalid || amount.invalid,
  }
}

function addToBucket(
  map: Map<string, MarketInstrumentRow[]>,
  key: string,
  instrument: MarketInstrumentRow,
): void {
  if (!key) return
  const list = map.get(key) ?? []
  list.push(instrument)
  map.set(key, list)
}

function loadContext(
  userId: string,
): Effect.Effect<ReconciliationContext, DatabaseError, Database> {
  return Effect.gen(function* () {
    const accountRows = yield* accountsRepository.listByUser(userId)
    const occurrenceRows = yield* pendingMovementsRepository.listByUser(userId)
    const transactionRows = yield* transactionsRepository.listByUser(userId)
    const instrumentRows = yield* marketRepository.listInstruments()
    const linkRows = yield* integrationsRepository.listMovementLinksByUser(userId)
    const detailsByTransactionId = yield* transactionsRepository.listTradeDetailsByTransactions(
      userId,
      transactionRows.map((row) => row.id),
    )

    const accountsById = new Map(accountRows.map((row) => [row.id, row] as const))
    const instrumentsById = new Map(instrumentRows.map((row) => [row.id, row] as const))
    const instrumentsBySymbol = new Map<string, MarketInstrumentRow[]>()
    const instrumentsByQuoteSymbol = new Map<string, MarketInstrumentRow[]>()
    for (const instrument of instrumentRows) {
      addToBucket(
        instrumentsBySymbol,
        normalizeReconciliationSymbol(instrument.normalizedSymbol || instrument.symbol),
        instrument,
      )
      addToBucket(
        instrumentsByQuoteSymbol,
        normalizeReconciliationSymbol(instrument.quoteSymbol),
        instrument,
      )
    }
    const occurrencesById = new Map(occurrenceRows.map((row) => [row.id, row] as const))
    const occurrenceByTransactionId = new Map<string, PendingMovementRow>()
    for (const row of occurrenceRows) {
      if (row.transactionId) occurrenceByTransactionId.set(row.transactionId, row)
    }
    const transactionsById = new Map(transactionRows.map((row) => [row.id, row] as const))
    const linksByTransactionId = new Map(linkRows.map((row) => [row.transactionId, row] as const))

    // A fulfilled occurrence without an external record is looked for on the day it was paid.
    const executedDate = (row: PendingMovementRow) =>
      row.transactionId && !linksByTransactionId.has(row.transactionId)
        ? transactionsById.get(row.transactionId)?.date
        : undefined
    const matcherOccurrences: RecurringOccurrenceCandidate[] = occurrenceRows.map((row) => ({
      id: row.id,
      ruleId: row.recurringRuleId,
      dueDate: executedDate(row) ?? row.dueDate,
      accountId: row.accountId,
      type: row.type,
      instrumentId: row.instrumentId,
      symbol: row.instrumentId ? (instrumentsById.get(row.instrumentId)?.symbol ?? null) : null,
      side: row.side,
      status: row.status,
      transactionId: row.transactionId,
      description: row.description,
      amount: row.amount,
    }))

    const occurrenceTransactionIds = new Set(occurrenceByTransactionId.keys())
    const matcherManualMovements: ManualMovementCandidate[] = []
    for (const transaction of transactionRows) {
      const detail = detailsByTransactionId.get(transaction.id)
      if (!detail) continue
      matcherManualMovements.push({
        id: transaction.id,
        type: transaction.type,
        accountId: transaction.accountId,
        date: transaction.date,
        instrumentId: detail.instrumentId,
        symbol: instrumentsById.get(detail.instrumentId)?.symbol ?? null,
        side: detail.side,
        amount: transaction.amount,
        currency: transaction.currency,
        description: transaction.description,
        externallyLinked: linksByTransactionId.has(transaction.id),
        occurrenceLinked: occurrenceTransactionIds.has(transaction.id),
      })
    }

    return {
      accountsById,
      instrumentsById,
      instrumentsBySymbol,
      instrumentsByQuoteSymbol,
      occurrencesById,
      occurrenceByTransactionId,
      transactionsById,
      detailsByTransactionId,
      linksByTransactionId,
      matcherOccurrences,
      matcherManualMovements,
    }
  })
}

function resolveFields(
  normalized: NormalizedInput,
  connection: IntegrationConnectionRow,
  context: ReconciliationContext,
): Resolution {
  const fields: OperationFields = { ...normalized.fields }
  let incompatibleReason: string | null = null
  let reviewReason: string | null = null

  if (normalized.adapterCompatibility === 'incompatible') {
    incompatibleReason = normalized.adapterReason ?? 'Operación incompatible.'
  } else if (normalized.adapterCompatibility === 'pending_review') {
    reviewReason = normalized.adapterReason ?? 'Operación pendiente de revisión.'
  }
  if (incompatibleReason === null && normalized.invalidDecimal) {
    incompatibleReason = 'El registro externo contiene un decimal no válido.'
  }
  if (connection.accountId && !context.accountsById.has(connection.accountId)) {
    incompatibleReason ??= 'La cuenta local de la conexión no existe.'
  }

  if (fields.instrumentId) {
    if (!context.instrumentsById.has(fields.instrumentId)) {
      fields.instrumentId = null
      incompatibleReason ??= 'El instrumento indicado no existe en el catálogo.'
    }
  } else if (fields.symbol && incompatibleReason === null) {
    const symbolMatches = context.instrumentsBySymbol.get(fields.symbol) ?? []
    if (symbolMatches.length === 1) {
      fields.instrumentId = symbolMatches[0].id
    } else if (symbolMatches.length > 1) {
      reviewReason ??= `El símbolo «${fields.symbol}» coincide con varios Instrumentos del catálogo.`
    } else {
      const quoteMatches = context.instrumentsByQuoteSymbol.get(fields.symbol) ?? []
      if (quoteMatches.length === 1) {
        fields.instrumentId = quoteMatches[0].id
      } else if (quoteMatches.length > 1) {
        reviewReason ??= `El símbolo «${fields.symbol}» coincide con varios Instrumentos del catálogo.`
      } else {
        incompatibleReason ??= `No hay un Instrumento del catálogo para el símbolo «${fields.symbol}».`
      }
    }
  }
  return { fields, incompatibleReason, reviewReason }
}

function matchOperationOf(
  fields: OperationFields,
  connection: IntegrationConnectionRow,
): MatchProviderOperation {
  return {
    accountId: connection.accountId,
    executedAt: fields.executedAt,
    timeZone: fields.timeZone,
    side: fields.side,
    instrumentId: fields.instrumentId,
    symbol: fields.symbol,
    quantity: fields.quantity,
    unitPrice: fields.unitPrice,
    fee: fields.fee,
    amount: fields.amount,
    currency: fields.currency,
  }
}

function evaluateOperation(
  resolution: Resolution,
  connection: IntegrationConnectionRow,
  context: ReconciliationContext,
): Evaluation {
  if (resolution.incompatibleReason) {
    return {
      fields: resolution.fields,
      kind: 'incompatible',
      reason: resolution.incompatibleReason,
      proposals: [],
    }
  }
  const match = matchProviderOperation({
    operation: matchOperationOf(resolution.fields, connection),
    occurrences: context.matcherOccurrences,
    manualMovements: context.matcherManualMovements,
  })
  if (resolution.reviewReason) {
    const proposals = 'proposals' in match ? [...match.proposals] : []
    return {
      fields: resolution.fields,
      kind: 'review',
      reason: resolution.reviewReason,
      proposals,
    }
  }
  if (match.kind === 'incompatible') {
    return {
      fields: resolution.fields,
      kind: 'incompatible',
      reason: match.reason,
      proposals: [],
    }
  }
  if (match.kind === 'link_occurrence') {
    return {
      fields: resolution.fields,
      kind: 'link_occurrence',
      reason: null,
      proposals: [...match.proposals],
      proposal: match.proposal,
    }
  }
  if (match.kind === 'create') {
    return { fields: resolution.fields, kind: 'create', reason: null, proposals: [] }
  }
  return {
    fields: resolution.fields,
    kind: 'review',
    reason: match.reason,
    proposals: [...match.proposals],
  }
}

function sameField(left: string | null | undefined, right: string | null | undefined): boolean {
  return (left ?? null) === (right ?? null)
}

function providerFieldsChanged(existing: ProviderOperationRow, fields: OperationFields): boolean {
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

/** Whether a new reading says nothing the stored record did not already say. */
export function isStoredReading(
  existing: ProviderOperationRow,
  input: ReconcileProviderOperationInput,
): boolean {
  const normalized = normalizeInput(input)
  return !normalized.invalidDecimal && !providerFieldsChanged(existing, normalized.fields)
}

function defaultDescription(fields: OperationFields, symbol: string | null): string {
  const action = fields.side === 'sell' ? 'Venta' : 'Compra'
  return `${action} ${fields.quantity ?? ''} ${symbol ?? ''}`.trim()
}

function providerFinancials(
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

function movementFinancialsMatch(
  movement: TransactionRow,
  detail: InvestmentTradeDetailRow | null,
  next: UpdateProviderFinancialsInput,
): boolean {
  if (!detail || detail.exchange) return false
  if (
    movement.date !== next.date ||
    (movement.time ?? null) !== (next.time ?? null) ||
    movement.currency !== next.currency ||
    detail.side !== next.operation.side ||
    detail.units !== next.operation.units
  ) {
    return false
  }
  if (
    toMinorUnits(movement.amount, movement.currency) !== toMinorUnits(next.amount, next.currency)
  ) {
    return false
  }
  if (
    toMinorUnits(detail.fee, detail.currency) !== toMinorUnits(next.operation.fee, next.currency)
  ) {
    return false
  }
  return detail.unitPrice === Number(toUnitPriceDecimal(next.operation.unitPrice))
}

function loadMovementView(
  userId: string,
  transactionId: string,
): Effect.Effect<ReconciledMovement | undefined, DatabaseError, Database> {
  return Effect.gen(function* () {
    const row = yield* transactionsRepository.get(userId, transactionId)
    if (!row) return undefined
    const detail = yield* transactionsRepository.getTradeDetailByTransaction(userId, transactionId)
    return { ...row, tradeDetail: detail ?? null }
  })
}

function resolveDestinationAccount(
  context: ReconciliationContext,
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
  context: ReconciliationContext,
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

function flushReadOnlyChanges(
  scope: ReconcileScope,
): Effect.Effect<number | undefined, DatabaseError, Database> {
  return Effect.gen(function* () {
    if (scope.readOnlyChanges.length === 0) return undefined
    const changes = scope.readOnlyChanges.splice(0)
    const revision = yield* recordReadOnlyChanges(scope.userId, changes)
    scope.revision = revision
    return revision
  })
}

function persistOperation(
  scope: ReconcileScope,
  existing: ProviderOperationRow | undefined,
  state: OperationState,
): Effect.Effect<ProviderOperationRow, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    if (!existing) {
      const operation = yield* integrationsRepository.createProviderOperation(scope.userId, {
        connectionId: scope.connection.id,
        provider: scope.connection.provider,
        externalId: scope.input.externalId,
        ...state.fields,
        compatibility: state.compatibility,
        compatibilityReason: state.reason,
      })
      scope.readOnlyChanges.push({
        entityType: 'providerOperation',
        entityId: operation.id,
        changeType: 'create',
        payload: operation,
      })
      return operation
    }
    const fieldsChanged = providerFieldsChanged(existing, state.fields)
    const compatibilityChanged =
      existing.compatibility !== state.compatibility ||
      (existing.compatibilityReason ?? null) !== state.reason
    if (!fieldsChanged && !compatibilityChanged) return existing
    const operation = yield* integrationsRepository.updateProviderOperation(
      scope.userId,
      existing.id,
      {
        ...state.fields,
        compatibility: state.compatibility,
        compatibilityReason: state.reason,
      },
      existing.version,
    )
    if (!operation) {
      return yield* Effect.fail(
        new RejectedCommandError('No se pudo actualizar el registro externo.'),
      )
    }
    scope.readOnlyChanges.push({
      entityType: 'providerOperation',
      entityId: operation.id,
      changeType: 'update',
      payload: operation,
    })
    return operation
  })
}

type ChangeScope = Pick<ReconcileScope, 'userId' | 'revision'>

function recordMovementChange(
  scope: ChangeScope,
  changeType: 'create' | 'update',
  movement: TransactionRow,
  detail: InvestmentTradeDetailRow | null,
): Effect.Effect<number, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    if (!detail) {
      return yield* Effect.fail(
        new RejectedCommandError('El movimiento de inversión necesita su operación.'),
      )
    }
    const nested = nestOperation({
      ...flattenOperation(detail),
      instrumentId: detail.instrumentId,
    })
    if (!nested) {
      return yield* Effect.fail(
        new RejectedCommandError('El movimiento de inversión necesita su operación.'),
      )
    }
    const payload = { ...movement, tradeDetail: tradeDetailOf(nested, detail.currency) }
    const revision = yield* recordSyncChange(scope.userId, {
      entityType: 'transaction',
      entityId: movement.id,
      changeType,
      payload,
    })
    scope.revision = revision
    return revision
  })
}

function createLink(
  scope: ReconcileScope,
  operation: ProviderOperationRow,
  transactionId: string,
  reason: string,
  confidence: string,
): Effect.Effect<MovementLinkRow, DatabaseError, Database> {
  return Effect.gen(function* () {
    const link = yield* integrationsRepository.createMovementLink(scope.userId, {
      provider: scope.connection.provider,
      connectionId: scope.connection.id,
      providerOperationId: operation.id,
      transactionId,
      role: 'origin',
      reason,
      confidence,
    })
    scope.readOnlyChanges.push({
      entityType: 'movementLink',
      entityId: link.id,
      changeType: 'create',
      payload: link,
    })
    return link
  })
}

/** Choosing something else for the operation says that these movements are not it. */
function markNotImported(
  scope: ReconcileScope,
  proposals: readonly ReconciliationProposal[],
): Effect.Effect<void, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    for (const proposal of proposals) {
      if (proposal.kind !== 'manualMovement') continue
      const { transactionId } = proposal
      if (scope.context.transactionsById.get(transactionId)?.notImported) continue
      const row = yield* transactionsRepository.update(scope.userId, transactionId, {
        notImported: true,
      })
      const detail = scope.context.detailsByTransactionId.get(transactionId)
      if (row) yield* recordMovementChange(scope, 'update', row, detail ?? null)
    }
  })
}

function updateMovementFinancials(
  scope: ChangeScope,
  movement: TransactionRow,
  detail: InvestmentTradeDetailRow | null,
  financials: UpdateProviderFinancialsInput,
): Effect.Effect<
  { movement: ReconciledMovement; updated: boolean },
  DatabaseError | RejectedCommandError,
  Database
> {
  return Effect.gen(function* () {
    if (movementFinancialsMatch(movement, detail, financials)) {
      return { movement: { ...movement, tradeDetail: detail }, updated: false }
    }
    const updated = yield* transactionsRepository.updateProviderFinancials(
      scope.userId,
      movement.id,
      financials,
      movement.version,
    )
    if (!updated) {
      return yield* Effect.fail(
        new RejectedCommandError('No se pudo actualizar el movimiento vinculado.'),
      )
    }
    const updatedDetail = yield* transactionsRepository.getTradeDetailByTransaction(
      scope.userId,
      updated.id,
    )
    yield* recordMovementChange(scope, 'update', updated, updatedDetail ?? null)
    return { movement: { ...updated, tradeDetail: updatedDetail ?? null }, updated: true }
  })
}

function applyOccurrenceLink(
  scope: ReconcileScope,
  operation: ProviderOperationRow,
  proposal: RecurringOccurrenceProposal,
  explicit: boolean,
): Effect.Effect<AppliedLink, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const occurrence = scope.context.occurrencesById.get(proposal.occurrenceId)
    if (!occurrence) {
      return yield* Effect.fail(
        new RejectedCommandError('La ocurrencia indicada ya no existe o no es candidata.'),
      )
    }
    const reason = explicit ? LINK_REASON.explicitOccurrence : LINK_REASON.recurringOccurrence
    const confidence = explicit ? 'explicit' : 'high'
    if (occurrence.transactionId) {
      // #657: the canonical resolver validates the current link and returns the
      // same row it leaves for a command-path confirmation.
      const canonical = yield* resolveOccurrenceWithinTransaction(scope.userId, {
        occurrenceId: occurrence.id,
        transactionId: occurrence.transactionId,
      })
      if (canonical.status === 'conflict' || canonical.status === 'not_found') {
        return yield* Effect.fail(
          new RejectedCommandError(
            canonical.message ?? 'No se pudo cumplir la ocurrencia con el movimiento actual.',
          ),
        )
      }
      const transactionId = canonical.transactionId ?? occurrence.transactionId
      const movementView = yield* loadMovementView(scope.userId, transactionId)
      if (!movementView) {
        return yield* Effect.fail(
          new RejectedCommandError('El movimiento de la ocurrencia ya no existe.'),
        )
      }
      const instrumentId = movementView.tradeDetail?.instrumentId ?? scope.fields.instrumentId
      if (!instrumentId) {
        return yield* Effect.fail(
          new RejectedCommandError('El movimiento vinculado necesita su instrumento local.'),
        )
      }
      const financials = providerFinancials(scope.fields, instrumentId)
      if (!financials) {
        return yield* Effect.fail(
          new RejectedCommandError('Los valores de la operación están fuera de rango.'),
        )
      }
      const updated = yield* updateMovementFinancials(
        scope,
        movementView,
        movementView.tradeDetail,
        financials,
      )
      if (canonical.revision !== undefined) scope.revision = canonical.revision
      const link = yield* createLink(scope, operation, movementView.id, reason, confidence)
      return {
        outcome: 'linked',
        link,
        movement: updated.movement,
        occurrence: canonical.occurrence ?? occurrence,
        movementUpdated: updated.updated,
      }
    }
    if (!occurrence.accountId || !occurrence.destinationAccountId || !occurrence.instrumentId) {
      return yield* Effect.fail(
        new RejectedCommandError(
          'La ocurrencia no tiene una plantilla completa para el movimiento.',
        ),
      )
    }
    const financials = providerFinancials(scope.fields, occurrence.instrumentId)
    if (!financials) {
      return yield* Effect.fail(
        new RejectedCommandError('Los valores de la operación están fuera de rango.'),
      )
    }
    const symbol =
      scope.fields.symbol ??
      scope.context.instrumentsById.get(occurrence.instrumentId)?.symbol ??
      null
    // #657: creating the Movement and fulfilling the occurrence is the same
    // canonical resolution the command path uses, so rows and changes match.
    const resolved = yield* resolveOccurrenceWithinTransaction(scope.userId, {
      occurrenceId: occurrence.id,
      transaction: {
        accountId: occurrence.accountId,
        categoryId: occurrence.categoryId,
        destinationAccountId: occurrence.destinationAccountId,
        type: 'investment',
        date: financials.date,
        time: financials.time,
        description: occurrence.description?.trim() || defaultDescription(scope.fields, symbol),
        amount: financials.amount,
        currency: financials.currency,
        declared: false,
        accountingMonth: occurrence.accountingMonth ?? null,
        operation: financials.operation,
      },
    })
    if (resolved.status !== 'applied' || !resolved.transaction || !resolved.occurrence) {
      return yield* Effect.fail(
        new RejectedCommandError(resolved.message ?? 'No se pudo cumplir la ocurrencia.'),
      )
    }
    if (resolved.revision !== undefined) scope.revision = resolved.revision
    const movement = yield* loadMovementView(scope.userId, resolved.transaction.id)
    if (!movement) {
      return yield* Effect.fail(
        new RejectedCommandError('El movimiento de la ocurrencia ya no existe.'),
      )
    }
    const link = yield* createLink(scope, operation, movement.id, reason, confidence)
    return {
      outcome: 'created',
      link,
      movement,
      occurrence: resolved.occurrence,
      movementUpdated: false,
    }
  })
}

function applyManualMovementLink(
  scope: ReconcileScope,
  operation: ProviderOperationRow,
  transactionId: string,
): Effect.Effect<AppliedLink, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const movement = yield* loadMovementView(scope.userId, transactionId)
    if (!movement) {
      return yield* Effect.fail(
        new RejectedCommandError('El movimiento indicado ya no existe o no es candidato.'),
      )
    }
    const instrumentId = movement.tradeDetail?.instrumentId ?? scope.fields.instrumentId
    if (!instrumentId) {
      return yield* Effect.fail(
        new RejectedCommandError('El movimiento necesita su instrumento local.'),
      )
    }
    const financials = providerFinancials(scope.fields, instrumentId)
    if (!financials) {
      return yield* Effect.fail(
        new RejectedCommandError('Los valores de la operación están fuera de rango.'),
      )
    }
    const updated = yield* updateMovementFinancials(
      scope,
      movement,
      movement.tradeDetail,
      financials,
    )
    const link = yield* createLink(
      scope,
      operation,
      movement.id,
      LINK_REASON.explicitMovement,
      'explicit',
    )
    return {
      outcome: 'linked',
      link,
      movement: updated.movement,
      movementUpdated: updated.updated,
    }
  })
}

function applyCreateMovement(
  scope: ReconcileScope,
  operation: ProviderOperationRow,
  confidence: 'explicit' | 'high',
): Effect.Effect<AppliedLink, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const accountId = scope.connection.accountId
    if (!accountId) {
      return yield* Effect.fail(
        new RejectedCommandError('La conexión no tiene una cuenta local disponible.'),
      )
    }
    const fields = scope.fields
    const instrumentId = fields.instrumentId
    if (!instrumentId) {
      return yield* Effect.fail(
        new RejectedCommandError('La operación necesita un instrumento del catálogo.'),
      )
    }
    const destinationAccountId = resolveDestinationAccount(
      scope.context,
      scope.connection,
      instrumentId,
    )
    if (!destinationAccountId) {
      return yield* Effect.fail(
        new RejectedCommandError(
          'No hay una cuenta de inversión disponible para registrar la operación.',
        ),
      )
    }
    const financials = providerFinancials(fields, instrumentId)
    if (!financials) {
      return yield* Effect.fail(
        new RejectedCommandError('Los valores de la operación están fuera de rango.'),
      )
    }
    const symbol = fields.symbol ?? scope.context.instrumentsById.get(instrumentId)?.symbol ?? null
    const movement = yield* transactionsRepository.create(scope.userId, {
      accountId,
      categoryId: null,
      destinationAccountId,
      type: 'investment',
      date: financials.date,
      time: financials.time,
      description: defaultDescription(fields, symbol),
      amount: financials.amount,
      currency: financials.currency,
      declared: false,
      accountingMonth: null,
      operation: financials.operation,
    })
    const detail = yield* transactionsRepository.getTradeDetailByTransaction(
      scope.userId,
      movement.id,
    )
    yield* recordMovementChange(scope, 'create', movement, detail ?? null)
    const link = yield* createLink(scope, operation, movement.id, LINK_REASON.imported, confidence)
    return {
      outcome: 'created',
      link,
      movement: { ...movement, tradeDetail: detail ?? null },
      movementUpdated: false,
    }
  })
}

function decisionMatchesExistingLink(
  decision: ReconciliationDecision,
  link: MovementLinkRow,
  context: ReconciliationContext,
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

type LinkedPlan =
  | { kind: 'unchanged' }
  | { kind: 'review'; reason: string }
  | { kind: 'update'; financials: UpdateProviderFinancialsInput }

/**
 * What a new reading of an already linked record asks for; preview and
 * execution share it. A linked row stored as `incompatible` is one whose
 * Movement the person kept from the inbox: it stays settled while the
 * provider's values and the reason are the ones they saw.
 */
function planLinkedRecord(
  existing: ProviderOperationRow,
  normalized: NormalizedInput,
  resolution: Resolution,
  evaluation: Evaluation,
  movement: ReconciledMovement,
): LinkedPlan {
  const unchanged = !providerFieldsChanged(existing, resolution.fields)
  if (
    unchanged &&
    existing.compatibility === 'compatible' &&
    normalized.adapterCompatibility === 'compatible'
  ) {
    return { kind: 'unchanged' }
  }
  const instrumentId = movement.tradeDetail?.instrumentId ?? resolution.fields.instrumentId
  const financials = instrumentId ? providerFinancials(resolution.fields, instrumentId) : null
  const reason =
    resolution.incompatibleReason ??
    (evaluation.kind === 'incompatible' ? evaluation.reason : null) ??
    resolution.reviewReason ??
    (instrumentId ? null : 'El movimiento vinculado necesita su instrumento local.')
  if (reason === null && financials) return { kind: 'update', financials }
  const reviewReason = reason ?? 'Los valores de la operación están fuera de rango.'
  return unchanged &&
    existing.compatibility === 'incompatible' &&
    existing.compatibilityReason === reviewReason
    ? { kind: 'unchanged' }
    : { kind: 'review', reason: reviewReason }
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

function findManualProposal(
  proposals: readonly ReconciliationProposal[],
  transactionId: string,
): ReconciliationProposal | undefined {
  return proposals.find(
    (proposal) => proposal.kind === 'manualMovement' && proposal.transactionId === transactionId,
  )
}

type Action =
  | { kind: 'review'; reason: string; proposals: ReconciliationProposal[] }
  | { kind: 'incompatible'; reason: string }
  | { kind: 'linkOccurrence'; proposal: RecurringOccurrenceProposal }
  | { kind: 'linkMovement'; transactionId: string }
  | { kind: 'create' }

function planAutomaticAction(
  scope: ReconcileScope,
  evaluation: Evaluation,
  operationId: string | undefined,
): Action {
  if (evaluation.kind === 'review') {
    return {
      kind: 'review',
      reason: evaluation.reason ?? 'Pendiente de revisión.',
      proposals: evaluation.proposals,
    }
  }
  if (evaluation.kind === 'link_occurrence' && evaluation.proposal) {
    const conflict = occurrenceLinkConflictReason(
      scope.context,
      evaluation.proposal.occurrenceId,
      operationId,
    )
    if (conflict) {
      return { kind: 'review', reason: conflict, proposals: evaluation.proposals }
    }
    return { kind: 'linkOccurrence', proposal: evaluation.proposal }
  }
  if (evaluation.kind === 'create') {
    if (
      !resolveDestinationAccount(scope.context, scope.connection, evaluation.fields.instrumentId)
    ) {
      return {
        kind: 'incompatible',
        reason: 'No hay una cuenta de inversión disponible para registrar la operación.',
      }
    }
    return { kind: 'create' }
  }
  return { kind: 'incompatible', reason: evaluation.reason ?? 'Operación incompatible.' }
}

function planExplicitAction(
  scope: ReconcileScope,
  evaluation: Evaluation,
  decision: Exclude<ReconciliationDecision, { kind: 'automatic' }>,
  existingOperation?: ProviderOperationRow,
): Effect.Effect<Action, RejectedCommandError, Database> {
  return Effect.gen(function* () {
    if (decision.kind === 'linkOccurrence') {
      const proposal = findOccurrenceProposal(evaluation.proposals, decision.occurrenceId)
      if (!proposal) {
        return yield* Effect.fail(
          new RejectedCommandError(
            'La ocurrencia indicada no es un candidato válido para este registro externo.',
          ),
        )
      }
      const conflict = occurrenceLinkConflictReason(
        scope.context,
        proposal.occurrenceId,
        existingOperation?.id,
      )
      if (conflict) return yield* Effect.fail(new RejectedCommandError(conflict))
      return { kind: 'linkOccurrence', proposal }
    }
    if (decision.kind === 'linkMovement') {
      const proposal = findManualProposal(evaluation.proposals, decision.transactionId)
      if (!proposal) {
        return yield* Effect.fail(
          new RejectedCommandError(
            'El movimiento indicado no es un candidato válido para este registro externo.',
          ),
        )
      }
      return { kind: 'linkMovement', transactionId: decision.transactionId }
    }
    if (!scope.fields.instrumentId) {
      return yield* Effect.fail(
        new RejectedCommandError('La operación necesita un instrumento del catálogo.'),
      )
    }
    if (!resolveDestinationAccount(scope.context, scope.connection, scope.fields.instrumentId)) {
      return yield* Effect.fail(
        new RejectedCommandError(
          'No hay una cuenta de inversión disponible para registrar la operación.',
        ),
      )
    }
    return { kind: 'create' }
  })
}

/** What the record says now and what is stored about it; preview and import start from it. */
function loadReading(
  userId: string,
  input: ReconcileProviderOperationInput,
): Effect.Effect<ReconciliationReading, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const connection = yield* integrationsRepository.getConnection(userId, input.connectionId)
    if (!connection) {
      return yield* Effect.fail(
        new RejectedCommandError('La conexión indicada no existe o no pertenece al usuario.'),
      )
    }
    if (connection.provider !== input.provider) {
      return yield* Effect.fail(
        new RejectedCommandError('El proveedor del registro no coincide con la conexión.'),
      )
    }
    const normalized = normalizeInput(input)
    const context = yield* loadContext(userId)
    const operation = yield* integrationsRepository.findProviderOperationByExternalId(
      userId,
      input.connectionId,
      input.externalId,
    )
    const link = operation
      ? yield* integrationsRepository.getMovementLinkByProviderOperationId(userId, operation.id)
      : undefined
    const resolution = resolveFields(normalized, connection, context)
    const evaluation = evaluateOperation(resolution, connection, context)
    const movement = link ? yield* loadMovementView(userId, link.transactionId) : undefined
    return { connection, context, normalized, resolution, evaluation, operation, link, movement }
  })
}

function reconcileInTransaction(
  userId: string,
  input: ReconcileProviderOperationInput,
  options: ReconcileOptions,
): Effect.Effect<ReconciliationResult, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const decision = options.decision ?? { kind: 'automatic' }
    const reading = yield* loadReading(userId, input)
    const { connection, context, normalized, resolution, evaluation } = reading
    const { operation: existingOperation, link: existingLink, movement } = reading
    const scope: ReconcileScope = {
      userId,
      input,
      connection,
      context,
      fields: resolution.fields,
      readOnlyChanges: [],
    }

    if (existingOperation && existingLink) {
      if (!decisionMatchesExistingLink(decision, existingLink, context)) {
        return yield* Effect.fail(
          new RejectedCommandError('El registro externo ya está vinculado a otro movimiento.'),
        )
      }
      if (!movement) {
        return yield* Effect.fail(new RejectedCommandError('El movimiento vinculado ya no existe.'))
      }
      const linked = {
        proposals: [],
        link: existingLink,
        occurrence: context.occurrenceByTransactionId.get(existingLink.transactionId),
      }
      const plan = planLinkedRecord(existingOperation, normalized, resolution, evaluation, movement)
      if (plan.kind === 'unchanged') {
        return {
          ...linked,
          outcome: 'linked',
          reason: null,
          operation: existingOperation,
          movement,
          movementUpdated: false,
        }
      }
      if (plan.kind === 'review') {
        // An explicit decision keeps the linked Movement as it is and settles the
        // reason the person saw in the inbox.
        const kept = decision.kind !== 'automatic'
        const seenReason =
          existingOperation.compatibility === 'pending_review'
            ? existingOperation.compatibilityReason
            : null
        const operation = yield* persistOperation(scope, existingOperation, {
          fields: resolution.fields,
          compatibility: kept ? 'incompatible' : 'pending_review',
          reason: kept ? (seenReason ?? plan.reason) : plan.reason,
        })
        const revision = yield* flushReadOnlyChanges(scope)
        return {
          ...linked,
          outcome: kept ? 'linked' : 'review',
          reason: kept ? null : plan.reason,
          operation,
          movement,
          revision,
          ...(kept ? { movementUpdated: false } : {}),
        }
      }
      const operation = yield* persistOperation(scope, existingOperation, {
        fields: resolution.fields,
        compatibility: 'compatible',
        reason: null,
      })
      const updated = yield* updateMovementFinancials(
        scope,
        movement,
        movement.tradeDetail,
        plan.financials,
      )
      const revision = yield* flushReadOnlyChanges(scope)
      return {
        ...linked,
        outcome: 'linked',
        reason: null,
        operation,
        movement: updated.movement,
        movementUpdated: updated.updated,
        revision: revision ?? scope.revision,
      }
    }

    const unchanged = existingOperation
      ? !isCorrection(existingOperation, normalized, resolution.fields)
      : false
    // A stored `incompatible` is never final by itself: the adapter declares its
    // own incompatibilities on every read, and a local cause (no investment
    // account, no Instrument…) may be solved since the last one.
    if (existingOperation && unchanged && existingOperation.compatibility === 'pending_review') {
      if (decision.kind === 'automatic') {
        return {
          outcome: 'review',
          proposals: evaluation.proposals,
          reason:
            existingOperation.compatibilityReason ??
            evaluation.reason ??
            'Operación pendiente de revisión.',
          operation: existingOperation,
        }
      }
    }

    const explicit = decision.kind !== 'automatic'
    if (evaluation.kind === 'incompatible' || resolution.incompatibleReason) {
      const reason = resolution.incompatibleReason ?? evaluation.reason ?? 'Operación incompatible.'
      const operation = yield* persistOperation(scope, existingOperation, {
        fields: resolution.fields,
        compatibility: 'incompatible',
        reason,
      })
      const revision = yield* flushReadOnlyChanges(scope)
      return {
        outcome: 'incompatible',
        proposals: [],
        reason,
        operation,
        revision: revision ?? scope.revision,
      }
    }

    let action: Action
    if (decision.kind === 'automatic') {
      action = planAutomaticAction(scope, evaluation, existingOperation?.id)
    } else {
      if (decision.kind === 'create') {
        if (!resolution.fields.instrumentId) {
          return yield* Effect.fail(
            new RejectedCommandError('La operación necesita un instrumento del catálogo.'),
          )
        }
      }
      action = yield* planExplicitAction(scope, evaluation, decision, existingOperation)
    }

    if (action.kind === 'incompatible') {
      const operation = yield* persistOperation(scope, existingOperation, {
        fields: resolution.fields,
        compatibility: 'incompatible',
        reason: action.reason,
      })
      const revision = yield* flushReadOnlyChanges(scope)
      return {
        outcome: 'incompatible',
        proposals: [],
        reason: action.reason,
        operation,
        revision: revision ?? scope.revision,
      }
    }
    if (action.kind === 'review') {
      const operation = yield* persistOperation(scope, existingOperation, {
        fields: resolution.fields,
        compatibility: 'pending_review',
        reason: action.reason,
      })
      const revision = yield* flushReadOnlyChanges(scope)
      return {
        outcome: 'review',
        proposals: action.proposals,
        reason: action.reason,
        operation,
        revision: revision ?? scope.revision,
      }
    }

    const operation = yield* persistOperation(scope, existingOperation, {
      fields: resolution.fields,
      compatibility: 'compatible',
      reason: null,
    })
    let applied: AppliedLink
    let declined: string[] = []
    if (action.kind === 'linkOccurrence') {
      applied = yield* applyOccurrenceLink(scope, operation, action.proposal, explicit)
    } else if (action.kind === 'linkMovement') {
      applied = yield* applyManualMovementLink(scope, operation, action.transactionId)
    } else {
      // Creating one with an occurrence proposed says that it is not the planned purchase.
      declined = evaluation.proposals.flatMap((proposal) =>
        explicit && proposal.kind === 'recurringOccurrence' ? [proposal.occurrenceId] : [],
      )
      applied = yield* applyCreateMovement(
        scope,
        operation,
        declined.length > 0 ? 'explicit' : 'high',
      )
    }
    if (applied.outcome === 'created') {
      yield* queueImportedTrade(
        userId,
        {
          transactionId: applied.movement.id,
          occurrenceId: applied.occurrence?.id ?? null,
          executedAt: resolution.fields.executedAt,
        },
        declined,
      )
    }
    if (explicit && action.kind !== 'linkMovement') {
      yield* markNotImported(scope, evaluation.proposals)
    }
    const revision = yield* flushReadOnlyChanges(scope)
    return {
      outcome: applied.outcome,
      proposals: [],
      reason: null,
      operation,
      link: applied.link,
      movement: applied.movement,
      occurrence: applied.occurrence,
      movementUpdated: applied.movementUpdated,
      revision: revision ?? scope.revision,
    }
  })
}

function isUniqueConflict(error: DatabaseError | RejectedCommandError): boolean {
  if (error instanceof RejectedCommandError) return false
  if (error._tag !== 'DatabaseError') return false
  const pattern = /unique constraint|constraint failed/i
  let current: unknown = error.cause
  const seen = new Set<unknown>()
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    const message = current instanceof Error ? current.message : String(current)
    if (pattern.test(message)) return true
    current = current instanceof Error ? current.cause : undefined
  }
  return false
}

/** Applies (or retries idempotently) one normalized external record. */
export function reconcileProviderOperation(
  userId: string,
  input: ReconcileProviderOperationInput,
  options: ReconcileOptions = {},
): Effect.Effect<ReconciliationResult, DatabaseError | RejectedCommandError, Database> {
  const run = transaction(reconcileInTransaction(userId, input, options))
  return run.pipe(Effect.catchIf(isUniqueConflict, () => run))
}

export interface ReconciliationReview {
  operation: ProviderOperationRow
  reason: string | null
  proposals: ReconciliationProposal[]
  /** Movement the record is already linked to: the only decision left is keeping it. */
  linkedMovement: ReconciliationLinkedMovement | null
}

function reconcileInputFromOperation(
  operation: ProviderOperationRow,
): ReconcileProviderOperationInput {
  return {
    connectionId: operation.connectionId,
    provider: operation.provider,
    externalId: operation.externalId,
    executedAt: operation.executedAt,
    timeZone: operation.timeZone,
    side: operation.side,
    instrumentId: operation.instrumentId,
    symbol: operation.symbol,
    quantity: operation.quantity,
    unitPrice: operation.unitPrice,
    fee: operation.fee,
    amount: operation.amount,
    currency: operation.currency,
    compatibility: operation.compatibility,
    compatibilityReason: operation.compatibilityReason,
  }
}

/**
 * Lists the external records waiting for an explicit reconciliation decision
 * (#664), computing their candidates with the same pure matcher the preview
 * and sync paths use. Read-only and provider-agnostic.
 */
export function listPendingReconciliationReviews(
  userId: string,
): Effect.Effect<ReconciliationReview[], DatabaseError, Database> {
  return Effect.gen(function* () {
    const operations = (yield* integrationsRepository.listProviderOperationsByUser(userId)).filter(
      (operation) => operation.compatibility === 'pending_review',
    )
    // The context reads every movement of the user: only worth it with something to review.
    if (operations.length === 0) return []
    const [connections, context] = yield* Effect.all(
      [integrationsRepository.listConnectionsByUser(userId), loadContext(userId)] as const,
      { concurrency: 'unbounded' },
    )
    const connectionById = new Map(connections.map((connection) => [connection.id, connection]))
    const linkedMovementByOperationId = new Map<string, ReconciliationLinkedMovement>()
    for (const link of context.linksByTransactionId.values()) {
      const movement = context.transactionsById.get(link.transactionId)
      if (!movement) continue
      linkedMovementByOperationId.set(link.providerOperationId, {
        transactionId: movement.id,
        description: movement.description,
        date: movement.date,
        amount: movement.amount,
        currency: movement.currency,
      })
    }
    const reviews: ReconciliationReview[] = []
    for (const operation of operations) {
      const connection = connectionById.get(operation.connectionId)
      if (!connection) continue
      const normalized = normalizeInput(reconcileInputFromOperation(operation))
      const resolution = resolveFields(normalized, connection, context)
      const evaluation = evaluateOperation(resolution, connection, context)
      const linkedMovement = linkedMovementByOperationId.get(operation.id) ?? null
      reviews.push({
        operation,
        reason:
          operation.compatibilityReason ??
          resolution.reviewReason ??
          evaluation.reason ??
          'Operación pendiente de revisión.',
        proposals:
          linkedMovement || evaluation.kind === 'incompatible' ? [] : [...evaluation.proposals],
        linkedMovement,
      })
    }
    return reviews.sort(
      (left, right) =>
        (right.operation.executedAt ?? '').localeCompare(left.operation.executedAt ?? '') ||
        left.operation.id.localeCompare(right.operation.id),
    )
  })
}

export type ExplicitReconciliationDecision = Exclude<ReconciliationDecision, { kind: 'automatic' }>

/**
 * Resolves one external record in review through the common reconciliation
 * service (#664): links a recurring occurrence or manual Movement, creates a
 * new imported Movement or, for a record already linked, keeps its Movement. Repeating the same decision is idempotent and
 * leaves no duplicate Movement; the operation, link and changes commit in one
 * transaction.
 */
export function resolveReconciliationReview(
  userId: string,
  operationId: string,
  decision: ExplicitReconciliationDecision,
): Effect.Effect<ReconciliationResult, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const operation = yield* integrationsRepository.getProviderOperation(userId, operationId)
    if (!operation) {
      return yield* Effect.fail(
        new RejectedCommandError(
          'El registro externo indicado no existe o no pertenece al usuario.',
        ),
      )
    }
    return yield* reconcileProviderOperation(userId, reconcileInputFromOperation(operation), {
      decision,
    })
  })
}

/** The records in review that have this movement among their candidates. */
export function reviewsProposing(
  userId: string,
  transactionId: string,
): Effect.Effect<string[], DatabaseError, Database> {
  return Effect.gen(function* () {
    // Reading the reviews loads every movement of the user: not for each expense of a bulk delete.
    const movement = yield* transactionsRepository.get(userId, transactionId)
    if (!movement || !isTrade(movement.type)) return []
    return (yield* listPendingReconciliationReviews(userId))
      .filter(({ proposals }) => findManualProposal(proposals, transactionId))
      .map(({ operation }) => operation.id)
  })
}

/** Leaves things as they were if the data is refused, here or in a repository; a failing database fails. */
function skipRejected<R>(
  effect: Effect.Effect<unknown, DatabaseError | RejectedCommandError, R>,
): Effect.Effect<void, DatabaseError, R> {
  return Effect.asVoid(effect).pipe(
    Effect.catch((error) =>
      error instanceof RejectedCommandError || error.cause instanceof RejectedCommandError
        ? Effect.void
        : Effect.fail(error),
    ),
  )
}

/**
 * Imports the records whose last candidate the person has just deleted, if that likeness was all
 * that kept them in review. One that cannot be imported stays there.
 */
export function importUnmatchedReviews(
  userId: string,
  operationIds: readonly string[],
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.gen(function* () {
    if (operationIds.length === 0) return
    const likeness: readonly (string | null)[] = Object.values(RECONCILIATION_REASONS)
    for (const { operation, proposals } of yield* listPendingReconciliationReviews(userId)) {
      if (!operationIds.includes(operation.id) || proposals.length > 0) continue
      if (!likeness.includes(operation.compatibilityReason)) continue
      yield* skipRejected(resolveReconciliationReview(userId, operation.id, { kind: 'create' }))
    }
  })
}

/** The imported Movements still free to fulfil an occurrence, each with its record. */
function unclaimedImports(userId: string, context: ReconciliationContext) {
  return Effect.gen(function* () {
    const operations = new Map(
      (yield* integrationsRepository.listProviderOperationsByUser(userId)).map((row) => [
        row.id,
        row,
      ]),
    )
    return [...context.linksByTransactionId.values()].flatMap((link) => {
      const operation = operations.get(link.providerOperationId)
      const movement = context.transactionsById.get(link.transactionId)
      const settled =
        !isUnclaimedImport(link) || context.occurrenceByTransactionId.has(link.transactionId)
      if (!operation || !movement || settled || operation.compatibility !== 'compatible') return []
      return [
        {
          transactionId: movement.id,
          operation: { ...operation, accountId: movement.accountId },
        },
      ]
    })
  })
}

/**
 * Fulfils the open occurrences whose purchase was imported before they existed (the rule was
 * written later, or its day began elsewhere before in UTC), with that same Movement. It takes the
 * plan's category, month and description where the person had written none. What is in doubt stays
 * in «Por confirmar», and so does one the data does not allow.
 */
export function fulfilOccurrencesWithImports(
  userId: string,
  today: string = todayUTC(),
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.gen(function* () {
    // The context reads every movement of the user: only worth it with a purchase to confirm.
    const open = (yield* pendingMovementsRepository.listByUser(userId)).some(
      (row) => row.status === 'pending' && isTrade(row.type ?? ''),
    )
    if (!open) return
    const context = yield* loadContext(userId)
    const imports = yield* unclaimedImports(userId, context)
    for (const pair of importedForOccurrences(imports, context.matcherOccurrences, today)) {
      yield* skipRejected(transaction(fulfilWithImport(userId, context, pair)))
    }
  })
}

function fulfilWithImport(
  userId: string,
  context: ReconciliationContext,
  { occurrenceId, transactionId }: { occurrenceId: string; transactionId: string },
  plan: OccurrencePlan = {},
): Effect.Effect<boolean, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const occurrence = { ...context.occurrencesById.get(occurrenceId)!, ...plan }
    const movement = context.transactionsById.get(transactionId)!
    const link = context.linksByTransactionId.get(transactionId)!
    const instrumentId = context.detailsByTransactionId.get(transactionId)?.instrumentId
    const symbol = instrumentId ? context.instrumentsById.get(instrumentId)?.symbol : undefined
    const resolved = yield* resolveOccurrenceWithinTransaction(userId, {
      occurrenceId,
      transactionId,
      transactionPatch: {
        // What the person has just changed wins over what the movement had.
        description: plan.description ?? mergedDescription(movement, occurrence, symbol ?? '').kept,
        categoryId: plan.categoryId ?? movement.categoryId ?? occurrence.categoryId,
        accountingMonth:
          plan.accountingMonth ?? movement.accountingMonth ?? occurrence.accountingMonth,
      },
      // One saved before investments required their destination account has none.
      occurrencePatch: {
        ...plan,
        destinationAccountId: occurrence.destinationAccountId ?? movement.destinationAccountId,
      },
    })
    if (resolved.status !== 'applied') return false
    yield* fulfilDelivery(userId, { transactionId, occurrenceId })
    const relinked = yield* integrationsRepository.relinkMovement(
      userId,
      link.id,
      transactionId,
      LINK_REASON.recurringOccurrence,
      'high',
    )
    yield* recordReadOnlyChanges(userId, [
      { entityType: 'movementLink', entityId: link.id, changeType: 'update', payload: relinked },
    ])
    return true
  })
}

/** What the person changed of an occurrence while confirming it. */
export type OccurrencePlan = Partial<
  Pick<PendingMovementRow, 'description' | 'categoryId' | 'accountingMonth'>
>

/**
 * «Es la misma» when confirming an occurrence: its purchase had been imported, perhaps in parts.
 * An occurrence has one Movement, so the largest part fulfils it, as the sync does with a whole
 * one; the others stay as they are and are not offered to another occurrence.
 */
export function fulfilOccurrenceWithParts(
  userId: string,
  occurrenceId: string,
  transactionIds: readonly string[],
  plan: OccurrencePlan = {},
): Effect.Effect<{ transactionId: string }, DatabaseError | RejectedCommandError, Database> {
  const reject = (message: string) => Effect.fail(new RejectedCommandError(message))
  return transaction(
    Effect.gen(function* () {
      const context = yield* loadContext(userId)
      const occurrence = context.occurrencesById.get(occurrenceId)
      if (!occurrence) return yield* reject('Este movimiento ya no está por confirmar.')
      // Already fulfilled with one of them, by the sync or because the answer was lost on the way.
      if (occurrence.transactionId && transactionIds.includes(occurrence.transactionId)) {
        return { transactionId: occurrence.transactionId }
      }
      const parts = (yield* unclaimedImports(userId, context))
        .filter(
          ({ transactionId, operation }) =>
            transactionIds.includes(transactionId) &&
            mayFulfilOccurrence(
              { ...operation, date: localDateOfOperation(operation) ?? '' },
              occurrenceId,
              context.matcherOccurrences,
            ),
        )
        .map(({ transactionId }) => context.transactionsById.get(transactionId)!)
        .toSorted((left, right) => Math.abs(right.amount) - Math.abs(left.amount))
      const [main, ...others] = parts
      if (!main || parts.length !== transactionIds.length) {
        return yield* reject('La compra importada ya no coincide con este movimiento.')
      }
      const fulfilled = yield* fulfilWithImport(
        userId,
        context,
        { occurrenceId, transactionId: main.id },
        plan,
      )
      if (!fulfilled) return yield* reject('Este movimiento ya no está por confirmar.')
      for (const { id } of others) {
        const link = context.linksByTransactionId.get(id)!
        const payload = yield* integrationsRepository.relinkMovement(
          userId,
          link.id,
          id,
          LINK_REASON.imported,
        )
        yield* recordReadOnlyChanges(userId, [
          { entityType: 'movementLink', entityId: link.id, changeType: 'update', payload },
        ])
      }
      return { transactionId: main.id }
    }),
  )
}

/**
 * «Es la misma»: the movement written by hand and the one this record had brought become one, with
 * the record's figures and what the person wrote. The one by hand stays, unless the imported one
 * fulfilled a recurring occurrence. Repeating it changes nothing.
 */
export function mergeImportedTwin(
  userId: string,
  operationId: string,
  movementId: string,
): Effect.Effect<{ transactionId: string }, DatabaseError | RejectedCommandError, Database> {
  const reject = (message: string) => Effect.fail(new RejectedCommandError(message))
  const merge = Effect.gen(function* () {
    const link = yield* integrationsRepository.getMovementLinkByProviderOperationId(
      userId,
      operationId,
    )
    if (!link) return yield* reject('La operación ya no tiene su movimiento importado.')
    if (link.transactionId === movementId) return { transactionId: movementId }
    const context = yield* loadContext(userId)
    const candidates = new Map(context.matcherManualMovements.map((row) => [row.id, row]))
    const [byHand, brought] = [movementId, link.transactionId].map((id) => candidates.get(id))
    const imported = yield* loadMovementView(userId, link.transactionId)
    const movement = yield* loadMovementView(userId, movementId)
    // Already merged into the imported one: the answer was lost on the way.
    if (imported && !movement) return { transactionId: imported.id }
    const detail = imported?.tradeDetail
    if (!byHand || !brought || !imported || !detail || !movement?.tradeDetail) {
      return yield* reject('El movimiento ya no existe.')
    }
    const same = matchesManualMovement(
      { ...brought, amount: String(brought.amount), fee: String(detail.fee) },
      byHand,
    )
    // Linked to one the person had written: that one is not the import's to remove.
    const taken = link.reason === LINK_REASON.explicitMovement
    if (taken || byHand.externallyLinked || byHand.occurrenceLinked || !same) {
      return yield* reject('El movimiento ya no coincide con el importado.')
    }
    const scope: ChangeScope = { userId }
    const [kept, removed] = brought.occurrenceLinked ? [imported, movement] : [movement, imported]
    if (kept === movement) {
      const relinked = yield* integrationsRepository.relinkMovement(
        userId,
        link.id,
        movementId,
        LINK_REASON.explicitMovement,
      )
      yield* recordReadOnlyChanges(userId, [
        { entityType: 'movementLink', entityId: link.id, changeType: 'update', payload: relinked },
      ])
      yield* updateMovementFinancials(scope, movement, movement.tradeDetail, {
        date: imported.date,
        time: imported.time,
        amount: imported.amount,
        currency: imported.currency,
        operation: {
          instrumentId: movement.tradeDetail.instrumentId,
          side: detail.side,
          units: detail.units,
          unitPrice: detail.unitPrice,
          fee: detail.fee,
          exchange: null,
        },
      })
    }
    const own = {
      description: mergedDescription(movement, imported, brought.symbol ?? '').kept,
      categoryId: movement.categoryId ?? imported.categoryId,
      declared: movement.declared || imported.declared,
      accountingMonth: movement.accountingMonth ?? imported.accountingMonth,
    }
    if ((Object.keys(own) as (keyof typeof own)[]).some((field) => own[field] !== kept[field])) {
      const row = yield* transactionsRepository.update(userId, kept.id, own)
      const stored = yield* transactionsRepository.getTradeDetailByTransaction(userId, kept.id)
      if (row) yield* recordMovementChange(scope, 'update', row, stored ?? null)
    }
    yield* mergeDeliveries(userId, { removed: removed.id, kept: kept.id })
    yield* transactionsRepository.remove(userId, removed.id)
    yield* recordSyncChange(userId, {
      entityType: 'transaction',
      entityId: removed.id,
      changeType: 'remove',
    })
    return { transactionId: kept.id }
  })
  return transaction(merge)
}

/**
 * Read-only preview of the decision the policy would take for a record (#663
 * will use it from the preview surface). Never writes rows or sync changes.
 */
export function proposeProviderOperation(
  userId: string,
  input: ReconcileProviderOperationInput,
): Effect.Effect<ReconciliationResult, DatabaseError | RejectedCommandError, Database> {
  return Effect.gen(function* () {
    const reading = yield* loadReading(userId, input)
    const { connection, context, normalized, resolution, evaluation } = reading
    const { operation: existingOperation, link: existingLink, movement } = reading
    if (existingOperation && existingLink) {
      const plan = movement
        ? planLinkedRecord(existingOperation, normalized, resolution, evaluation, movement)
        : undefined
      return {
        outcome: 'proposal',
        proposals: [],
        reason: plan?.kind === 'review' ? plan.reason : null,
        operation: existingOperation,
        link: existingLink,
        movement,
        occurrence: context.occurrenceByTransactionId.get(existingLink.transactionId),
        suggestion: plan?.kind === 'review' ? 'review' : 'linked',
      }
    }
    const unchanged = existingOperation
      ? !isCorrection(existingOperation, normalized, resolution.fields)
      : false
    if (existingOperation && unchanged && existingOperation.compatibility === 'pending_review') {
      return {
        outcome: 'proposal',
        proposals: evaluation.proposals,
        reason:
          existingOperation.compatibilityReason ??
          evaluation.reason ??
          'Operación pendiente de revisión.',
        operation: existingOperation,
        suggestion: 'review',
      }
    }
    if (resolution.incompatibleReason || evaluation.kind === 'incompatible') {
      return {
        outcome: 'proposal',
        proposals: [],
        reason: resolution.incompatibleReason ?? evaluation.reason ?? 'Operación incompatible.',
        operation: existingOperation,
        suggestion: 'incompatible',
      }
    }
    if (evaluation.kind === 'review') {
      return {
        outcome: 'proposal',
        proposals: evaluation.proposals,
        reason: evaluation.reason ?? 'Pendiente de revisión.',
        operation: existingOperation,
        suggestion: 'review',
      }
    }
    if (evaluation.kind === 'link_occurrence' && evaluation.proposal) {
      const conflict = occurrenceLinkConflictReason(
        context,
        evaluation.proposal.occurrenceId,
        existingOperation?.id,
      )
      if (conflict) {
        return {
          outcome: 'proposal',
          proposals: evaluation.proposals,
          reason: conflict,
          operation: existingOperation,
          suggestion: 'review',
        }
      }
      return {
        outcome: 'proposal',
        proposals: evaluation.proposals,
        reason: null,
        operation: existingOperation,
        suggestion: 'link_occurrence',
      }
    }
    if (!resolveDestinationAccount(context, connection, resolution.fields.instrumentId)) {
      return {
        outcome: 'proposal',
        proposals: [],
        reason: 'No hay una cuenta de inversión disponible para registrar la operación.',
        operation: existingOperation,
        suggestion: 'incompatible',
      }
    }
    return {
      outcome: 'proposal',
      proposals: [],
      reason: null,
      operation: existingOperation,
      suggestion: 'create',
    }
  })
}
