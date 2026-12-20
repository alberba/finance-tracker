/**
 * Durable recurring writes: confirming a pending movement (#492).
 *
 * The caller (the recurring store) makes the financial decision — it resolves
 * the edit, validates it and builds the movement. This module receives that
 * decision and hides the rest: persisting a reservation per pending before the
 * optimistic confirmation, resolving the private references when the commands
 * are published, publishing the movement **before** the pending update that
 * references it, and resuming or settling the work after a reload.
 *
 * It shares only the transactional mechanisms #490 introduced (the durable
 * intent header/progress records in the queue database and the atomic
 * movement publication); it is not a generic flow executor and has no rule of
 * its own. Rule, occurrence and calendar coordination lives in its sibling
 * `recurring-rule-write.ts` (#493), with only the small protocol vocabulary in
 * `recurring-intent-support.ts` shared.
 *
 * Boundary (ADR-0006, #625): this module returns effects; the recurring
 * store's actions run them through the sync store's runner and show their
 * typed failures. The Effect-based storage protocol stays in
 * `durable-intents`/`movement-publication`/`outbox`.
 *
 * Guarantees:
 * - A reservation is unique per pending (its intent id is derived from the
 *   pending id) and keeps the resolved edit, **one** movement id and the
 *   timestamps. The movement command is published in the same transaction that
 *   accepts the reservation; if the acceptance fails, neither exists. A second
 *   tab or a reload reads the reservation instead of deciding again.
 * - The pending update is only built after the server acknowledged that
 *   movement, so a pending never points at a movement that could not exist. A
 *   failure keeps the reservation; the next resume retries from the stored
 *   decision.
 * - Commands keep their own `commandId`/content while their outcome is
 *   uncertain. Only an explicit retry after a definitive failure publishes a
 *   new attempt, keeping the movement identity.
 * - Discarding never reverts a confirmed movement; the reservation stays so a
 *   repeat cannot create a second one, and the partial result stays visible.
 *   A pending already confirmed and linked is forgotten so the queue cannot
 *   grow without bound.
 */

import { Cause, Effect } from 'effect'

import {
  applyPendingEdit,
  distinctAccountingMonth,
  type ResolvedPendingEdit,
} from '../../domain/recurring/pending'
import type { InvestmentSide, Transaction } from '../../scripts/types'
import { carriesDestination, isTrade } from '../../domain/transactions/movement-types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { awaitQueuedCreate, type IntentionError } from './command-mapping'
import type { ClientRuntimeServices } from './runtime'
import { isReadOnlyDemoActive } from './demo-source'
import {
  isUnresolvedIntent,
  type DurableIntentKind,
  type DurableIntentRecord,
  type DurableIntentState,
  type DurableIntentView,
  type IntentPayload,
  type IntentWaitReason,
} from './durable-intents'
import { buildMovementData, movementFingerprint } from './movement-commands'
import { movementPublicationWriterId } from './movement-publication'
import type { OutboxCommandInput } from './outbox'
import {
  RECONCILING_MESSAGE,
  awaitInstrumentTracking,
  operationData,
  payloadNumber,
  payloadText,
  stepOf,
} from './recurring-intent-support'

/** The user's already-decided confirmation of one pending movement. */
interface PendingConfirmationRequest {
  pendingId: string
  /** The pending's rule, kept so the update resolves the same parent. */
  ruleId: string
  /** The financial fields after the edit, validated by the caller. */
  resolved: ResolvedPendingEdit
  /** The movement the user accepted, with its single minted id and timestamps. */
  transaction: Transaction
  /** The user edited the pending before confirming it. */
  edited: boolean
  /** The pending row's own timestamps, preserved across a reload. */
  pendingCreatedAt: string
  pendingUpdatedAt: string
  /**
   * The pending's version as seen at acceptance (#624): the version the
   * pending update will base on, whenever the resume publishes it.
   */
  pendingVersion?: number
}

type PendingConfirmationFailureReason =
  'invalid' | 'not-found' | 'storage' | 'reconciling' | 'conflict'

export type PendingConfirmationOutcome =
  | { accepted: true; transactionId: string }
  | { accepted: false; reason: PendingConfirmationFailureReason; message?: string }

/** The reservation as the status surfaces need it, without phases or closures. */
export interface PendingConfirmationStatus {
  pendingId: string
  transactionId: string
  state: DurableIntentState
  movementQueued: boolean
  movementConfirmed: boolean
  pendingLinked: boolean
  waitingFor: IntentWaitReason | null
  failure: string | null
  discarded: boolean
}

interface PendingConfirmationDiscard {
  discarded: boolean
  /** The movement had already been confirmed: it is kept, the link is not. */
  keptMovement: boolean
  message?: string
}

const PENDING_CONFIRMATION_KIND = 'pendingConfirmation' as const
const MOVEMENT_STEP = 'movement'
const PENDING_STEP = 'pending'
const INTENT_PREFIX = 'pendingConfirmation:'

/**
 * The reservation's durable name. Derived from the pending's own identity
 * (ADR 0001), so two tabs confirming the same pending agree on one record.
 */
const pendingConfirmationIntentId = (pendingId: string): string => `${INTENT_PREFIX}${pendingId}`

export const PARTIAL_CONFIRMATION_MESSAGE =
  'El movimiento se guardó, pero el pendiente no se pudo enlazar. Reintenta para completarlo sin duplicar el movimiento.'

interface StoredDecision {
  pendingId: string
  ruleId: string
  resolved: ResolvedPendingEdit
  transaction: Transaction
  edited: boolean
  pendingCreatedAt: string
  pendingUpdatedAt: string
  pendingVersion?: number
}

// -- public interface ---------------------------------------------------------

/**
 * Accepts a pending confirmation. Resolves after the reservation is durable,
 * the optimistic confirmation is projected and the publication was kicked
 * off; it never waits for the server. Without an authenticated sync runtime
 * (demo or fixtures) it keeps the previous memory-only behaviour.
 */
export function confirmPendingMovement(
  request: PendingConfirmationRequest,
): Effect.Effect<PendingConfirmationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) {
      projectDecision(request)
      return { accepted: true, transactionId: request.transaction.id }
    }
    const syncStore = useSyncStore()
    const ownerUserId = syncStore.userId
    if (!ownerUserId) {
      projectDecision(request)
      return { accepted: true, transactionId: request.transaction.id }
    }

    const intentId = pendingConfirmationIntentId(request.pendingId)
    // The movement command commits in the same transaction that accepts the
    // reservation (#490/#491): there is no accepted state whose first effect is
    // not already durable. If a required reference is still unresolved, the
    // reservation is accepted as waiting and publishes the movement later.
    const movementCommand = yield* buildAcceptanceMovementCommand(request)
    const accepted = yield* syncStore.acceptPendingConfirmationEffect({
      id: intentId,
      kind: PENDING_CONFIRMATION_KIND,
      ownerUserId,
      targetIds: [request.pendingId],
      steps: [MOVEMENT_STEP, PENDING_STEP],
      payload: encodeDecision(request),
      ...(movementCommand
        ? {
            commands: [{ step: MOVEMENT_STEP, command: movementCommand }],
            // The generation record is durable with the command itself (#489):
            // a movement accepted here is not an implicit generation 0 for the
            // link module, it is a published movement.
            publications: [
              {
                id: request.transaction.id,
                status: 'active' as const,
                type: request.transaction.type,
                instrumentId: request.transaction.instrumentId ?? null,
                unlinked: false,
                origin: 'movement' as const,
                fingerprint: movementFingerprint(request.transaction),
                writerId: movementPublicationWriterId(),
              },
            ],
          }
        : { waitingFor: 'private-configuration' as const }),
    })
    if (!accepted) {
      return {
        accepted: false,
        reason: 'storage',
        message: syncStore.lastError ?? undefined,
      }
    }
    if (accepted.intent.ownerUserId !== ownerUserId) {
      return {
        accepted: false,
        reason: 'storage',
        message: 'La confirmación pertenece a otra sesión.',
      }
    }
    const stored = decodeDecision(accepted.intent.payload)
    if (!stored) {
      return {
        accepted: false,
        reason: 'storage',
        message: 'No se pudo leer la confirmación guardada.',
      }
    }
    if (accepted.intent.discardRequested) {
      return {
        accepted: false,
        reason: 'reconciling',
        message: RECONCILING_MESSAGE,
      }
    }
    // A failure or an explicit discard was the previous word on this pending: a
    // new confirmation is a new command attempt over the same movement identity.
    if (needsExplicitRetry(accepted)) {
      const retried = yield* syncStore.retryIntentEffect(intentId)
      if (!retried) {
        return { accepted: false, reason: 'storage', message: syncStore.lastError ?? undefined }
      }
      const retriedDecision = decodeDecision(retried.intent.payload)
      if (!retriedDecision) return { accepted: false, reason: 'storage' }
      const projected = yield* projectStoredDecision(intentId, retriedDecision)
      if (!projected.accepted) return projected
      yield* publishPendingConfirmation(intentId)
      return { accepted: true, transactionId: retriedDecision.transaction.id }
    }

    const projected = yield* projectStoredDecision(intentId, stored)
    if (!projected.accepted) return projected
    if (isUnresolvedIntent(accepted.intent)) yield* publishPendingConfirmation(intentId)
    return { accepted: true, transactionId: stored.transaction.id }
  })
}

/**
 * Re-projects every accepted confirmation and publishes whatever step the
 * queue does not own yet. Called at startup, on reconnection and after a
 * catalog/config confirmation; it never decides the financial values again.
 */
export function resumePendingConfirmations(): Effect.Effect<
  void,
  IntentionError,
  ClientRuntimeServices
> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return
    const syncStore = useSyncStore()
    if (!syncStore.userId) return
    const views = yield* syncStore.listIntentsEffect()
    for (const view of views) {
      if (view.intent.kind !== PENDING_CONFIRMATION_KIND) continue
      if (view.intent.ownerUserId !== syncStore.userId) continue
      if (!isUnresolvedIntent(view.intent)) continue
      const decision = decodeDecision(view.intent.payload)
      if (!decision) {
        // An unreadable stored request can never rebuild its commands: fail
        // it visibly instead of skipping it on every resume forever (the
        // same policy rule writes already apply to their payloads).
        yield* syncStore.failIntentEffect(view.intent.id, 'No se pudo leer el cambio guardado.')
        continue
      }
      // A definitive failure or a discard waits for the user's explicit retry.
      // If the movement was already confirmed, the pending must still be
      // re-projected as confirmed and linked after a reload: the server may
      // still report the pending row open (its update was the rejected step),
      // and reopening it locally would offer a second confirmation. The
      // reservation remains either way.
      if (view.intent.failure || view.intent.discardRequested) {
        if (stepOf(view, MOVEMENT_STEP)?.state === 'confirmed') reconcileConfirmedLink(decision)
        continue
      }
      const projected = yield* projectStoredDecision(view.intent.id, decision)
      if (!projected.accepted) continue
      yield* publishPendingConfirmation(view.intent.id)
    }
    yield* pruneSettledConfirmations()
  })
}

/**
 * Forgets confirmations whose pending is already confirmed and linked in the
 * read model. Keeping them would only grow the queue database: the pending is
 * closed, so it can no longer enable a second movement. Unresolved, discarded
 * and partial reservations are kept on purpose.
 */
function pruneSettledConfirmations(): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const financialStore = useFinancialStateStore()
    const views = yield* syncStore.listIntentsEffect()
    for (const view of views) {
      if (view.intent.kind !== PENDING_CONFIRMATION_KIND) continue
      if (view.intent.state !== 'confirmed') continue
      const decision = decodeDecision(view.intent.payload)
      if (!decision) continue
      const pending = financialStore.state.pendingMovements.find(
        (item) => item.id === decision.pendingId,
      )
      if (!pending || pending.status !== 'confirmed') continue
      if (pending.transactionId !== decision.transaction.id) continue
      yield* syncStore.deleteIntentEffect(view.intent.id)
    }
  })
}

/**
 * Explicit retry of a failed or discarded confirmation: same reservation,
 * same movement id, new command attempts only for the steps that need one.
 */
export function retryPendingConfirmation(
  pendingId: string,
): Effect.Effect<PendingConfirmationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return { accepted: false, reason: 'not-found' }
    const syncStore = useSyncStore()
    if (!syncStore.userId) return { accepted: false, reason: 'not-found' }
    const intentId = pendingConfirmationIntentId(pendingId)
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view) return { accepted: false, reason: 'not-found' }
    const decision = decodeDecision(view.intent.payload)
    if (!decision) return { accepted: false, reason: 'storage' }
    if (view.intent.discardRequested) {
      return {
        accepted: false,
        reason: 'reconciling',
        message: RECONCILING_MESSAGE,
      }
    }
    const retried = yield* syncStore.retryIntentEffect(intentId)
    if (!retried)
      return { accepted: false, reason: 'storage', message: syncStore.lastError ?? undefined }
    const projected = yield* projectStoredDecision(intentId, decision)
    if (!projected.accepted) return projected
    yield* publishPendingConfirmation(intentId)
    return { accepted: true, transactionId: decision.transaction.id }
  })
}

/**
 * Discards the cancellable remainder. A confirmed movement is never reverted:
 * the reservation is kept (so no second movement can be confirmed) and the
 * partial state is persisted for the status surface. An in-flight request is
 * reconciled first and reported as such.
 */
export function discardPendingConfirmation(
  pendingId: string,
): Effect.Effect<PendingConfirmationDiscard, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return { discarded: true, keptMovement: false }
    const syncStore = useSyncStore()
    if (!syncStore.userId) return { discarded: true, keptMovement: false }
    const intentId = pendingConfirmationIntentId(pendingId)
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view) return { discarded: true, keptMovement: false }
    const decision = decodeDecision(view.intent.payload)
    const result = yield* syncStore.discardIntentEffect(intentId)
    if (!result) {
      return {
        discarded: false,
        keptMovement: false,
        message: syncStore.lastError ?? 'No se pudo descartar la confirmación.',
      }
    }
    if (!result.finalized) {
      return {
        discarded: false,
        keptMovement: result.kept > 0,
        message: RECONCILING_MESSAGE,
      }
    }
    if (result.kept > 0) {
      // The movement is confirmed: reverting it would be another financial
      // action, and reopening the pending would enable a second confirmation.
      // Keep the pending confirmed and linked to that movement (reconciling the
      // link in this projection) and surface the partial result.
      if (decision) reconcileConfirmedLink(decision)
      yield* syncStore.failIntentEffect(intentId, PARTIAL_CONFIRMATION_MESSAGE)
      return { discarded: true, keptMovement: true, message: PARTIAL_CONFIRMATION_MESSAGE }
    }
    if (decision) revertProjection(decision)
    return { discarded: true, keptMovement: false }
  })
}

/** The reservation state for one pending, or `null` when there is none. */
export function pendingConfirmationStatus(
  pendingId: string,
): Effect.Effect<PendingConfirmationStatus | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return null
    const syncStore = useSyncStore()
    if (!syncStore.userId) return null
    const intentId = pendingConfirmationIntentId(pendingId)
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view) return null
    const decision = decodeDecision(view.intent.payload)
    if (!decision) return null
    const movement = stepOf(view, MOVEMENT_STEP)
    const pending = stepOf(view, PENDING_STEP)
    return {
      pendingId,
      transactionId: decision.transaction.id,
      state: view.intent.state,
      movementQueued: movement?.state === 'queued' || movement?.state === 'sending',
      movementConfirmed: movement?.state === 'confirmed',
      pendingLinked: pending?.state === 'confirmed',
      waitingFor: view.intent.waitingFor,
      failure: view.intent.failure,
      discarded: view.intent.state === 'discarded',
    }
  })
}

function buildAcceptanceMovementCommand(
  request: PendingConfirmationRequest,
): Effect.Effect<OutboxCommandInput | null, IntentionError, ClientRuntimeServices> {
  const build: Effect.Effect<OutboxCommandInput | null, IntentionError, ClientRuntimeServices> =
    Effect.gen(function* () {
      const data = yield* buildMovementData(request.transaction, useFinancialStateStore().currency)
      if (!data) return null
      return {
        action: 'create',
        entityType: 'transaction',
        data: { ...data, id: request.transaction.id },
      }
    })
  // A reference that cannot be resolved keeps the reservation waiting; it is
  // never a reason to report the confirmation as failed.
  return build.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.succeed(null),
    ),
  )
}

// -- projection ---------------------------------------------------------------

type ProjectionOutcome =
  | { accepted: true }
  | { accepted: false; reason: PendingConfirmationFailureReason; message?: string }

function projectDecision(decision: PendingConfirmationRequest): void {
  const financialStore = useFinancialStateStore()
  financialStore.commitState((draft) => {
    if (!draft.transactions.some((item) => item.id === decision.transaction.id)) {
      draft.transactions.push({ ...transactionWithSymbol(decision.transaction) })
    }
    const current = draft.pendingMovements.find((item) => item.id === decision.pendingId)
    if (!current || current.status !== 'pending') return
    current.status = 'confirmed'
    current.transactionId = decision.transaction.id
    if (decision.edited) applyPendingEdit(current, decision.resolved, decision.pendingUpdatedAt)
    else current.updatedAt = decision.pendingUpdatedAt
  })
}

function projectStoredDecision(
  intentId: string,
  decision: StoredDecision,
): Effect.Effect<ProjectionOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const financialStore = useFinancialStateStore()
    const projected: {
      failure: { reason: PendingConfirmationFailureReason; message: string } | null
    } = { failure: null }
    financialStore.commitState((draft) => {
      const current = draft.pendingMovements.find((item) => item.id === decision.pendingId)
      if (!current) {
        projected.failure = { reason: 'not-found', message: 'El pendiente ya no está disponible.' }
        return
      }
      if (current.status === 'confirmed') {
        if (current.transactionId && current.transactionId !== decision.transaction.id) {
          projected.failure = {
            reason: 'conflict',
            message: 'Este pendiente ya se confirmó con otro movimiento.',
          }
          return
        }
        // Already projected (a reload, a repeated call or the outbox overlay):
        // keep the accepted movement visible without touching the pending again.
        if (!draft.transactions.some((item) => item.id === decision.transaction.id)) {
          draft.transactions.push({ ...transactionWithSymbol(decision.transaction) })
        }
        return
      }
      if (current.status !== 'pending') {
        projected.failure = { reason: 'conflict', message: 'El pendiente ya no está abierto.' }
        return
      }
      if (!draft.transactions.some((item) => item.id === decision.transaction.id)) {
        draft.transactions.push({ ...transactionWithSymbol(decision.transaction) })
      }
      current.status = 'confirmed'
      current.transactionId = decision.transaction.id
      if (decision.edited) applyPendingEdit(current, decision.resolved, decision.pendingUpdatedAt)
      else current.updatedAt = decision.pendingUpdatedAt
    })
    if (projected.failure) {
      yield* useSyncStore().failIntentEffect(intentId, projected.failure.message)
      return { accepted: false, ...projected.failure }
    }
    return { accepted: true }
  })
}

/**
 * Adds the display symbol derived from the catalog instrument (#654); the
 * symbol is never stored or an identity, only a reading for the surfaces
 * that show it before the next sync brings the projected movement.
 */
function transactionWithSymbol(transaction: Transaction): Transaction {
  if (!transaction.instrumentId || transaction.symbol) return transaction
  const instrument = useFinancialStateStore().state.instruments.find(
    (item) => item.id === transaction.instrumentId,
  )
  return instrument?.symbol ? { ...transaction, symbol: instrument.symbol } : transaction
}

/**
 * Reconciles the pending→movement relation without undoing either side: the
 * confirmed movement stays in the ledger and the pending keeps pointing at it,
 * so no surface can offer another confirmation for the same pending. If the
 * server later reports the pending still open, the durable reservation remains
 * the guard against a second movement (see `confirmPendingMovement`).
 */
function reconcileConfirmedLink(decision: StoredDecision): void {
  useFinancialStateStore().commitState((draft) => {
    if (!draft.transactions.some((item) => item.id === decision.transaction.id)) {
      draft.transactions.push({ ...transactionWithSymbol(decision.transaction) })
    }
    const current = draft.pendingMovements.find((item) => item.id === decision.pendingId)
    if (!current) return
    current.status = 'confirmed'
    current.transactionId = decision.transaction.id
  })
}

function revertProjection(decision: StoredDecision): void {
  useFinancialStateStore().commitState((draft) => {
    draft.transactions = draft.transactions.filter((item) => item.id !== decision.transaction.id)
    const current = draft.pendingMovements.find((item) => item.id === decision.pendingId)
    if (!current) return
    if (current.status === 'confirmed' && current.transactionId === decision.transaction.id) {
      current.status = 'pending'
      current.transactionId = null
    }
  })
}

// -- publication --------------------------------------------------------------

function publishPendingConfirmation(
  intentId: string,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  const publish = Effect.gen(function* () {
    const syncStore = useSyncStore()
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view) return
    if (view.intent.kind !== PENDING_CONFIRMATION_KIND) return
    if (view.intent.ownerUserId !== syncStore.userId) return
    if (!isUnresolvedIntent(view.intent)) return
    if (view.intent.failure || view.intent.discardRequested) return
    const decision = decodeDecision(view.intent.payload)
    if (!decision) {
      yield* syncStore.failIntentEffect(intentId, 'No se pudo leer el cambio guardado.')
      return
    }
    const movement = stepOf(view, MOVEMENT_STEP)
    const pending = stepOf(view, PENDING_STEP)
    if (!movement || !pending) return
    if (movement.state === 'cancelled' || movement.state === 'failed') return

    // Movement first: the pending update must never reference a movement whose
    // command could not exist.
    if (movement.state === 'pending') {
      const data = yield* buildMovementData(decision.transaction, useFinancialStateStore().currency)
      if (!data) {
        yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
        return
      }
      const [result] = yield* syncStore.publishMovementCommandsEffect([
        {
          movementId: decision.transaction.id,
          plan: { action: 'create', data: { ...data, id: decision.transaction.id } },
          origin: 'movement',
          type: decision.transaction.type,
          instrumentId: decision.transaction.instrumentId ?? null,
          fingerprint: movementFingerprint(decision.transaction),
          intent: { intentId, step: MOVEMENT_STEP },
        },
      ])
      if (!result || result.outcome === 'unresolved') {
        yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
        return
      }
      if (result.outcome !== 'published') return
    }

    // The pending update references the movement row: wait for the server's
    // acknowledgement so a movement the server rejects can never leave a
    // dangling pending→movement link. This is the one extra round trip the
    // "movement before pending" guarantee costs.
    const afterMovement = (yield* syncStore.listIntentsEffect()).find(
      (item) => item.intent.id === intentId,
    )
    if (!afterMovement || stepOf(afterMovement, MOVEMENT_STEP)?.state !== 'confirmed') return
    if (pending.state !== 'pending') return
    const command = yield* buildPendingConfirmationCommand(decision)
    if (!command) {
      yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
      return
    }
    yield* syncStore.publishIntentCommandsEffect(intentId, [{ step: PENDING_STEP, command }])
  })
  // A transient failure leaves the reservation accepted: the next resume
  // retries with the same identity. Do not mark it failed here.
  return publish.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.void,
    ),
  )
}

function buildPendingConfirmationCommand(
  decision: StoredDecision,
): Effect.Effect<OutboxCommandInput | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    // References are ids (#624). The pending update bases on the version seen
    // at acceptance, stored with the reservation; reservations written before
    // that fall back to the version the State carries now. Without any
    // version the pending row has not been acknowledged yet and the
    // reservation waits instead of inventing a link.
    const pendingVersion =
      decision.pendingVersion ??
      useFinancialStateStore().state.pendingMovements.find((item) => item.id === decision.pendingId)
        ?.version
    if (typeof pendingVersion !== 'number') return null
    const recurringRuleId = decision.ruleId
    if (!recurringRuleId) return null
    yield* awaitQueuedCreate('recurringRule', recurringRuleId)
    const accountId = decision.resolved.accountId
    if (!accountId) return null
    yield* awaitQueuedCreate('account', accountId)
    let destinationAccountId: string | null = null
    if (carriesDestination(decision.resolved.type)) {
      if (!decision.resolved.destinationAccountId) return null
      destinationAccountId = decision.resolved.destinationAccountId
      yield* awaitQueuedCreate('account', destinationAccountId)
    }
    const categoryId = decision.resolved.categoryId
    if (!categoryId) return null
    yield* awaitQueuedCreate('category', categoryId)
    if (isTrade(decision.resolved.type)) {
      yield* awaitInstrumentTracking(decision.resolved.instrumentId)
    }
    const transactionId = decision.transaction.id
    return {
      action: 'update',
      entityType: 'pendingMovement',
      entityId: decision.pendingId,
      baseVersion: pendingVersion,
      patch: {
        recurringRuleId,
        accountId,
        destinationAccountId,
        categoryId,
        amount: decision.resolved.amount,
        currency: useFinancialStateStore().currency,
        dueDate: decision.resolved.occurrenceDate,
        accountingMonth: decision.resolved.accountingMonth ?? null,
        type: decision.resolved.type,
        description: decision.resolved.description,
        ...operationData(decision.resolved),
        transactionId,
        status: 'confirmed',
      },
    }
  })
}

// -- persist / restore the decided intent --------------------------------------

function encodeDecision(request: PendingConfirmationRequest): IntentPayload {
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
    movementCreatedAt: transaction.createdAt ?? new Date().toISOString(),
    pendingCreatedAt: request.pendingCreatedAt,
    pendingUpdatedAt: request.pendingUpdatedAt,
    ...(request.pendingVersion !== undefined ? { pendingVersion: request.pendingVersion } : {}),
  }
}

function decodeDecision(payload: IntentPayload): StoredDecision | null {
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
  const pendingCreatedAt = payloadText(payload, 'pendingCreatedAt')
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
    !pendingCreatedAt ||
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
    createdAt: movementCreatedAt,
  }
  const pendingVersion = payloadNumber(payload, 'pendingVersion')
  return {
    pendingId,
    ruleId,
    resolved,
    transaction,
    edited: payload.edited === true,
    pendingCreatedAt,
    pendingUpdatedAt,
    ...(pendingVersion !== null ? { pendingVersion } : {}),
  }
}

function needsExplicitRetry(view: DurableIntentView): boolean {
  if (view.intent.discardRequested) return false
  return (
    view.intent.failure !== null ||
    view.steps.some((step) => step.state === 'failed' || step.state === 'cancelled')
  )
}

// -- intent actions shared with the sidebar -----------------------------------

/**
 * The intent kinds the recurring module owns. The sidebar's retry/discard
 * actions must route them here instead of the generic intent discard: a
 * partial confirmation keeps its confirmed movement, pending link and
 * reconciliation retry visible, and a rule write needs its own retry/discard
 * rules.
 */
export const isRecurringIntentKind = (kind: DurableIntentKind): boolean =>
  kind === PENDING_CONFIRMATION_KIND || kind === 'recurringRuleWrite'

/**
 * Runs one retry/discard action for a recurring intent, returning whether it
 * could be applied. The caller (shell/status surface) stays ignorant of the
 * kind-specific guarantees.
 */
export function runRecurringIntentAction(
  intent: DurableIntentRecord,
  action: 'retry' | 'discard',
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (intent.kind === PENDING_CONFIRMATION_KIND) {
      const pendingId = payloadText(intent.payload, 'pendingId') ?? intent.targetIds[0] ?? null
      if (!pendingId) return false
      if (action === 'retry') return (yield* retryPendingConfirmation(pendingId)).accepted
      return (yield* discardPendingConfirmation(pendingId)).discarded
    }
    if (intent.kind === 'recurringRuleWrite') {
      const ruleId = payloadText(intent.payload, 'ruleId') ?? intent.targetIds[0] ?? null
      if (!ruleId) return false
      const { retryRecurringRuleWrites, discardRecurringRuleWrites } = yield* Effect.promise(
        () => import('./recurring-rule-write'),
      )
      if (action === 'retry') return (yield* retryRecurringRuleWrites(ruleId)).accepted
      return (yield* discardRecurringRuleWrites(ruleId)).discarded
    }
    return false
  })
}
