/**
 * What the person decided when confirming an occurrence, as its durable intent keeps it: enough to
 * write the command again after a reload, a refusal or a wait, without deciding anything twice.
 */

import { Effect } from 'effect'

import {
  applyPendingEdit,
  distinctAccountingMonth,
  type ResolvedPendingEdit,
} from '../../domain/recurring/pending'
import type { InvestmentSide, Transaction } from '../../domain/model'
import { carriesDestination } from '../../domain/transactions/movement-types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import type { IntentionError } from './command-mapping'
import { isUnresolvedIntent, type DurableIntentView, type IntentPayload } from './durable-intents'
import type { OutboxCommandInput } from './outbox'
import { operationData, payloadNumber, payloadText } from './recurring-intent-support'
import type { ClientRuntimeServices } from './runtime'

/** The user's already-decided confirmation of one pending movement. */
export interface ConfirmationDecision {
  pendingId: string
  ruleId: string
  /** The financial fields after the edit, validated by the caller. */
  resolved: ResolvedPendingEdit
  /** The movement the user accepted, with its single minted id and timestamps. */
  transaction: Transaction
  /** The user edited the pending before confirming it. */
  edited: boolean
  pendingUpdatedAt: string
  /** The version this device saw; absent when the occurrence had not reached the server. */
  pendingVersion?: number
  /** The occurrence's due date, which finds it when the server holds it under another id. */
  originalOccurrenceDate: string
}

export interface StoredDecision extends ConfirmationDecision {
  /** Another device's movement fulfilled it: the person's edit still has to go over that one. */
  adoptedEditPending: boolean
  adoptedEditApplied: boolean
  resolutionNotice: string | null
}

// -- commands -----------------------------------------------------------------

/** What the person accepted of the occurrence. */
export function acceptedOccurrence({ resolved }: ConfirmationDecision): Record<string, unknown> {
  return {
    accountId: resolved.accountId,
    destinationAccountId:
      (carriesDestination(resolved.type) && resolved.destinationAccountId) || null,
    categoryId: resolved.categoryId,
    amount: resolved.amount,
    currency: useFinancialStateStore().currency,
    accountingMonth: resolved.accountingMonth ?? null,
    type: resolved.type,
    description: resolved.description,
    ...operationData(resolved),
  }
}

/** Confirms the occurrence and records `movement` in one command. */
export function confirmOccurrenceCommand(
  decision: ConfirmationDecision,
  movement: Record<string, unknown>,
): OutboxCommandInput {
  return {
    action: 'confirmOccurrence',
    occurrenceId: decision.pendingId,
    recurringRuleId: decision.ruleId,
    dueDate: decision.originalOccurrenceDate,
    occurrence: acceptedOccurrence(decision),
    transaction: { ...movement, id: decision.transaction.id },
  }
}

// -- projection ---------------------------------------------------------------

export function findDraftPending<T extends { id: string; ruleId: string; occurrenceDate: string }>(
  pendingMovements: T[],
  decision: Pick<ConfirmationDecision, 'pendingId' | 'ruleId' | 'originalOccurrenceDate'>,
): T | undefined {
  const direct = pendingMovements.find((item) => item.id === decision.pendingId)
  if (direct) return direct
  return pendingMovements.find(
    (item) =>
      item.ruleId === decision.ruleId && item.occurrenceDate === decision.originalOccurrenceDate,
  )
}

/**
 * Shows the occurrence confirmed with its movement, unless it is not open any more: then what the
 * server holds stays on screen.
 */
export function projectDecision(decision: ConfirmationDecision): void {
  useFinancialStateStore().commitState((draft) => {
    const current = findDraftPending(draft.pendingMovements, decision)
    if (current?.status !== 'pending') return
    if (!draft.transactions.some((item) => item.id === decision.transaction.id)) {
      draft.transactions.push({ ...transactionWithSymbol(decision.transaction) })
    }
    current.status = 'confirmed'
    current.transactionId = decision.transaction.id
    if (decision.edited) applyPendingEdit(current, decision.resolved, decision.pendingUpdatedAt)
    else current.updatedAt = decision.pendingUpdatedAt
  })
}

/** Opens the occurrence again, without the movement that was never saved. */
export function revertProjection(decision: ConfirmationDecision): void {
  useFinancialStateStore().commitState((draft) => {
    draft.transactions = draft.transactions.filter((item) => item.id !== decision.transaction.id)
    const current = findDraftPending(draft.pendingMovements, decision)
    if (!current) return
    if (current.status === 'confirmed' && current.transactionId === decision.transaction.id) {
      current.status = 'pending'
      current.transactionId = null
    }
  })
}

/**
 * Adds the display symbol derived from the catalog instrument (#654); the
 * symbol is never stored or an identity, only a reading for the surfaces
 * that show it before the next sync brings the projected movement.
 */
export function transactionWithSymbol(transaction: Transaction): Transaction {
  if (!transaction.instrumentId || transaction.symbol) return transaction
  const instrument = useFinancialStateStore().state.instruments.find(
    (item) => item.id === transaction.instrumentId,
  )
  return instrument?.symbol ? { ...transaction, symbol: instrument.symbol } : transaction
}

// -- what the server holds ------------------------------------------------------

/**
 * Why the occurrence can no longer be confirmed, if another device skipped or removed it. Without a
 * seen version it may not have reached the server yet, unless a restored backup took its rule.
 */
export function lostOccurrence(
  decision: ConfirmationDecision,
  views: readonly DurableIntentView[],
): Effect.Effect<string | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const occurrence = yield* syncStore.serverPendingMovementEffect(
      decision.pendingId,
      decision.ruleId,
      decision.originalOccurrenceDate,
    )
    if (occurrence) {
      return occurrence.status === 'skipped' || occurrence.status === 'cancelled'
        ? 'El vencimiento ya se había omitido o cancelado.'
        : null
    }
    const mayStillArrive =
      decision.pendingVersion === undefined &&
      ((yield* syncStore.serverMayHaveEffect('recurringRule', decision.ruleId)) ||
        views.some(
          ({ intent }) =>
            intent.kind === 'recurringRuleWrite' &&
            isUnresolvedIntent(intent) &&
            intent.targetIds.includes(decision.ruleId),
        ))
    return mayStillArrive ? null : 'El vencimiento ya no existe.'
  })
}

// -- persist / restore --------------------------------------------------------

export function encodeDecision(request: ConfirmationDecision): IntentPayload {
  const { resolved, transaction } = request
  return {
    pendingId: request.pendingId,
    ruleId: request.ruleId,
    transactionId: transaction.id,
    occurrenceDate: resolved.occurrenceDate,
    type: resolved.type,
    accountId: resolved.accountId,
    destinationAccountId: resolved.destinationAccountId ?? null,
    categoryId: resolved.categoryId,
    description: resolved.description,
    amount: resolved.amount,
    signedAmount: resolved.signedAmount,
    month: transaction.month,
    edited: request.edited,
    instrumentId: resolved.instrumentId ?? null,
    side: resolved.side ?? null,
    units: resolved.units ?? null,
    unitPrice: resolved.unitPrice ?? null,
    fee: resolved.fee ?? null,
    time: resolved.time ?? null,
    declared: Boolean(transaction.declared),
    notImported: transaction.notImported === true,
    movementCreatedAt: transaction.createdAt ?? new Date().toISOString(),
    pendingUpdatedAt: request.pendingUpdatedAt,
    originalOccurrenceDate: request.originalOccurrenceDate,
    ...(request.pendingVersion !== undefined ? { pendingVersion: request.pendingVersion } : {}),
  }
}

export function decodeDecision(payload: IntentPayload): StoredDecision | null {
  const pendingId = payloadText(payload, 'pendingId')
  const ruleId = payloadText(payload, 'ruleId')
  const transactionId = payloadText(payload, 'transactionId')
  const occurrenceDate = payloadText(payload, 'occurrenceDate')
  const type = payloadText(payload, 'type')
  const accountId = payloadText(payload, 'accountId')
  const categoryId = payloadText(payload, 'categoryId')
  const description = payloadText(payload, 'description')
  const amount = payloadNumber(payload, 'amount')
  const signedAmount = payloadNumber(payload, 'signedAmount')
  const month = payloadNumber(payload, 'month')
  const movementCreatedAt = payloadText(payload, 'movementCreatedAt')
  const pendingUpdatedAt = payloadText(payload, 'pendingUpdatedAt')
  if (
    !pendingId ||
    !ruleId ||
    !transactionId ||
    !occurrenceDate ||
    !type ||
    !accountId ||
    !categoryId ||
    description === null ||
    amount === null ||
    signedAmount === null ||
    month === null ||
    !movementCreatedAt ||
    !pendingUpdatedAt
  )
    return null
  const accountingMonth = distinctAccountingMonth(occurrenceDate, month)
  const resolved: ResolvedPendingEdit = {
    type: type as ResolvedPendingEdit['type'],
    occurrenceDate,
    ...(accountingMonth ? { accountingMonth } : {}),
    accountId,
    ...(payloadText(payload, 'destinationAccountId')
      ? { destinationAccountId: payloadText(payload, 'destinationAccountId')! }
      : {}),
    categoryId,
    description,
    amount,
    signedAmount,
    ...(payloadText(payload, 'instrumentId')
      ? { instrumentId: payloadText(payload, 'instrumentId')! }
      : {}),
    ...(payloadText(payload, 'side')
      ? { side: payloadText(payload, 'side') as InvestmentSide }
      : {}),
    ...(payloadNumber(payload, 'units') !== null
      ? { units: payloadNumber(payload, 'units')! }
      : {}),
    ...(payloadNumber(payload, 'unitPrice') !== null
      ? { unitPrice: payloadNumber(payload, 'unitPrice')! }
      : {}),
    ...(payloadNumber(payload, 'fee') !== null ? { fee: payloadNumber(payload, 'fee')! } : {}),
    ...(payloadText(payload, 'time') ? { time: payloadText(payload, 'time')! } : {}),
  }
  const transaction: Transaction = {
    id: transactionId,
    date: occurrenceDate,
    month: month as Transaction['month'],
    type: resolved.type,
    accountId,
    ...(resolved.destinationAccountId
      ? { destinationAccountId: resolved.destinationAccountId }
      : {}),
    categoryId,
    description,
    amount: signedAmount,
    ...(resolved.instrumentId ? { instrumentId: resolved.instrumentId } : {}),
    ...(resolved.side ? { side: resolved.side } : {}),
    ...(resolved.units !== undefined ? { units: resolved.units } : {}),
    ...(resolved.unitPrice !== undefined ? { unitPrice: resolved.unitPrice } : {}),
    ...(resolved.fee !== undefined ? { fee: resolved.fee } : {}),
    ...(resolved.time ? { time: resolved.time } : {}),
    declared: payload.declared === true,
    ...(payload.notImported === true ? { notImported: true } : {}),
    createdAt: movementCreatedAt,
  }
  const pendingVersion = payloadNumber(payload, 'pendingVersion')
  const originalOccurrenceDate = payloadText(payload, 'originalOccurrenceDate') ?? occurrenceDate
  const resolutionNotice = payloadText(payload, 'resolutionNotice')
  return {
    pendingId,
    ruleId,
    resolved,
    transaction,
    edited: payload.edited === true,
    pendingUpdatedAt,
    ...(pendingVersion !== null ? { pendingVersion } : {}),
    originalOccurrenceDate,
    adoptedEditPending: payload.adoptedEditPending === true,
    adoptedEditApplied: payload.adoptedEditApplied === true,
    resolutionNotice,
  }
}
