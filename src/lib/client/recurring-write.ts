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
import type { CommandResolution } from '../server/sync/command-schemas'
import {
  RECONCILING_MESSAGE,
  awaitInstrumentTracking,
  hasTemplateReferences,
  needsExplicitRetry,
  operationData,
  payloadNumber,
  payloadText,
  stepOf,
} from './recurring-intent-support'
import { rowKey, type UnsavedChange } from './unsaved-changes'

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
  pendingUpdatedAt: string
  /**
   * The pending's version as seen at acceptance (#624): the version the
   * pending update will base on, whenever the resume publishes it.
   */
  pendingVersion?: number
  /** The occurrence date before any edit, for resolving the canonical natural key. */
  originalOccurrenceDate?: string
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
  /** The canonical server link was adopted instead of a local minted Movement. */
  adopted: boolean
  /** A discreet notice surfaced when local edits met a canonical resolution. */
  notice: string | null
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

/**
 * Finds the reservation for an occurrence id. A canonical occurrence id may
 * differ from the local id the reservation was born with (#658): the payload
 * and fixed targets were remapped, while the intent's durable key stays its
 * acceptance identity.
 */
function findPendingConfirmationView(
  views: readonly DurableIntentView[],
  pendingId: string,
): DurableIntentView | undefined {
  const direct = views.find((view) => view.intent.id === pendingConfirmationIntentId(pendingId))
  if (direct) return direct
  return views.find(
    (view) =>
      view.intent.kind === PENDING_CONFIRMATION_KIND &&
      (view.intent.targetIds.includes(pendingId) || view.intent.payload.pendingId === pendingId),
  )
}

export const PARTIAL_CONFIRMATION_MESSAGE =
  'El movimiento se guardó sin enlazar con su pendiente; reintenta, no se duplicará.'

/** How the server refused a confirmation dated on another due date, before it kept its own. */
const DUE_DATE_TAKEN_MESSAGE = 'Ya existe una ocurrencia para esa regla y fecha.'

/** How the server refuses to link a movement that it no longer has. */
const MOVEMENT_GONE_MESSAGE = 'El movimiento indicado no existe o no pertenece al usuario.'

/** A server resolution that already names its Movement. */
type CanonicalResolution = CommandResolution & { transactionId: string }

interface StoredDecision {
  pendingId: string
  ruleId: string
  resolved: ResolvedPendingEdit
  transaction: Transaction
  edited: boolean
  pendingUpdatedAt: string
  pendingVersion?: number
  originalOccurrenceDate: string
  adopted: boolean
  adoptedEditPending: boolean
  adoptedEditApplied: boolean
  resolutionNotice: string | null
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
      if (projected.canonical) {
        const adopted = yield* adoptPendingConfirmation(
          intentId,
          retriedDecision,
          projected.canonical,
        )
        return { accepted: true, transactionId: adopted.transactionId }
      }
      yield* publishPendingConfirmation(intentId)
      return { accepted: true, transactionId: retriedDecision.transaction.id }
    }

    const projected = yield* projectStoredDecision(intentId, stored)
    if (!projected.accepted) return projected
    if (projected.canonical) {
      const adopted = yield* adoptPendingConfirmation(intentId, stored, projected.canonical)
      return { accepted: true, transactionId: adopted.transactionId }
    }
    if (isUnresolvedIntent(accepted.intent)) yield* publishPendingConfirmation(intentId)
    return { accepted: true, transactionId: stored.transaction.id }
  })
}

/**
 * Re-projects every accepted confirmation and publishes whatever step the
 * queue does not own yet. Called at startup, on reconnection and after a
 * catalog/config confirmation; it never decides the financial values again.
 * Before publishing it adopts any server-confirmed occurrence link (#658), so
 * an offline confirmation replaced by a canonical Movement never creates a
 * ghost one. `publish: false` keeps the startup projection offline-safe while
 * the full bootstrap/pull runs first. `downloaded` says the server's state was
 * just read: only then is a half-done confirmation recovered or closed, because
 * an old copy, or none, would take what it lacks for removed.
 */
export function resumePendingConfirmations(
  options: { publish?: boolean; downloaded?: boolean } = {},
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  const publish = options.publish !== false
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return
    const syncStore = useSyncStore()
    if (!syncStore.userId) return
    const views = yield* syncStore.listIntentsEffect()
    for (const view of views) {
      if (view.intent.kind !== PENDING_CONFIRMATION_KIND) continue
      if (view.intent.ownerUserId !== syncStore.userId) continue
      let decision = decodeDecision(view.intent.payload)
      if (!decision) {
        if (!isUnresolvedIntent(view.intent)) continue
        // An unreadable stored request can never rebuild its commands: fail
        // it visibly instead of skipping it on every resume forever (the
        // same policy rule writes already apply to their payloads).
        yield* syncStore.failIntentEffect(view.intent.id, 'No se pudo leer el cambio guardado.')
        continue
      }
      // A resolved canonical link with permitted local edits still pending
      // (its canonical rows arrive with the pull) publishes the corrective
      // commands before the reservation can be forgotten.
      if (!isUnresolvedIntent(view.intent)) {
        if (view.intent.state === 'confirmed' && decision.adoptedEditPending && publish) {
          yield* applyAdoptedLocalEdit(view.intent.id, decision)
        }
        continue
      }
      if (options.downloaded) {
        if (yield* closeIfUndone(view, decision, views)) continue
        if (yield* abandonIfOrphaned(view, decision)) continue
      }
      // A definitive failure or a discard waits for the user's explicit retry.
      // If the movement was already confirmed, the pending must still be
      // re-projected as confirmed and linked after a reload: the server may
      // still report the pending row open (its update was the rejected step),
      // and reopening it locally would offer a second confirmation. The
      // reservation remains either way.
      const occurrenceId = options.downloaded ? yield* occurrenceToRetry(view, decision) : null
      if (occurrenceId) {
        const previous = { occurrenceId: decision.pendingId }
        // Its edit is an old one: if another device fulfilled the occurrence since, that stands.
        decision = { ...decision, pendingId: occurrenceId, adoptedEditApplied: true }
        yield* syncStore.adoptIntentResolutionEffect({
          intentId: view.intent.id,
          resolution: { occurrenceId, transactionId: null },
          previous,
          payload: { adoptedEditApplied: true },
        })
        yield* syncStore.retryIntentEffect(view.intent.id)
      } else if (view.intent.failure || view.intent.discardRequested) {
        if (stepOf(view, MOVEMENT_STEP)?.state === 'confirmed') reconcileConfirmedLink(decision)
        continue
      }
      if (yield* adoptIfServerConfirmed(view.intent.id, decision)) continue
      const projected = yield* projectStoredDecision(view.intent.id, decision)
      if (!projected.accepted) continue
      if (projected.canonical) {
        yield* adoptPendingConfirmation(view.intent.id, decision, projected.canonical)
        continue
      }
      if (publish) yield* publishPendingConfirmation(view.intent.id)
    }
    yield* pruneSettledConfirmations()
  })
}

/**
 * Forgets confirmations whose pending is already confirmed and linked in the
 * read model. Keeping them would only grow the queue database: the pending is
 * closed, so it can no longer enable a second movement. Unresolved, discarded
 * and partial reservations are kept on purpose; an adopted edit waiting for
 * its canonical rows keeps the reservation until it publishes.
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
      if (decision.adoptedEditPending) continue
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
    const view = findPendingConfirmationView(yield* syncStore.listIntentsEffect(), pendingId)
    if (!view) return { accepted: false, reason: 'not-found' }
    const resolvedIntentId = view.intent.id
    const decision = decodeDecision(view.intent.payload)
    if (!decision) return { accepted: false, reason: 'storage' }
    if (view.intent.discardRequested) {
      return {
        accepted: false,
        reason: 'reconciling',
        message: RECONCILING_MESSAGE,
      }
    }
    const retried = yield* syncStore.retryIntentEffect(resolvedIntentId)
    if (!retried)
      return { accepted: false, reason: 'storage', message: syncStore.lastError ?? undefined }
    const projected = yield* projectStoredDecision(resolvedIntentId, decision)
    if (!projected.accepted) return projected
    if (projected.canonical) {
      const adopted = yield* adoptPendingConfirmation(
        resolvedIntentId,
        decision,
        projected.canonical,
      )
      return { accepted: true, transactionId: adopted.transactionId }
    }
    yield* publishPendingConfirmation(resolvedIntentId)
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
    const view = findPendingConfirmationView(yield* syncStore.listIntentsEffect(), pendingId)
    if (!view) return { discarded: true, keptMovement: false }
    const intentId = view.intent.id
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
    const view = findPendingConfirmationView(yield* syncStore.listIntentsEffect(), pendingId)
    if (!view) return null
    const decision = decodeDecision(view.intent.payload)
    if (!decision) return null
    const movement = stepOf(view, MOVEMENT_STEP)
    const pending = stepOf(view, PENDING_STEP)
    return {
      pendingId: decision.pendingId,
      transactionId: decision.transaction.id,
      state: view.intent.state,
      movementQueued: movement?.state === 'queued' || movement?.state === 'sending',
      movementConfirmed: movement?.state === 'confirmed',
      pendingLinked: pending?.state === 'confirmed',
      waitingFor: view.intent.waitingFor,
      failure: view.intent.failure,
      discarded: view.intent.state === 'discarded',
      adopted: decision.adopted,
      notice: decision.resolutionNotice,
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
  | { accepted: true; canonical?: CanonicalResolution }
  | { accepted: false; reason: PendingConfirmationFailureReason; message?: string }

function findDraftPending<T extends { id: string; ruleId: string; occurrenceDate: string }>(
  pendingMovements: T[],
  decision: Pick<StoredDecision, 'pendingId' | 'ruleId' | 'originalOccurrenceDate'>,
): T | undefined {
  const direct = pendingMovements.find((item) => item.id === decision.pendingId)
  if (direct) return direct
  return pendingMovements.find(
    (item) =>
      item.ruleId === decision.ruleId && item.occurrenceDate === decision.originalOccurrenceDate,
  )
}

function projectDecision(decision: PendingConfirmationRequest): void {
  const financialStore = useFinancialStateStore()
  financialStore.commitState((draft) => {
    if (!draft.transactions.some((item) => item.id === decision.transaction.id)) {
      draft.transactions.push({ ...transactionWithSymbol(decision.transaction) })
    }
    const current = findDraftPending(draft.pendingMovements, {
      ...decision,
      originalOccurrenceDate: decision.originalOccurrenceDate ?? decision.resolved.occurrenceDate,
    })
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
      canonical: CanonicalResolution | null
    } = { failure: null, canonical: null }
    financialStore.commitState((draft) => {
      const current = findDraftPending(draft.pendingMovements, decision)
      if (!current) {
        projected.failure = { reason: 'not-found', message: 'El pendiente ya no está disponible.' }
        return
      }
      if (current.status === 'confirmed') {
        if (current.transactionId && current.transactionId !== decision.transaction.id) {
          // The server-confirmed canonical link is adopted instead of treating
          // an externally fulfilled occurrence as a hard conflict (#658).
          projected.canonical = {
            occurrenceId: current.id,
            transactionId: current.transactionId,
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
    if (projected.canonical) return { accepted: true, canonical: projected.canonical }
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
    const current = findDraftPending(draft.pendingMovements, decision)
    if (!current) return
    current.status = 'confirmed'
    current.transactionId = decision.transaction.id
  })
}

function revertProjection(decision: StoredDecision): void {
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

// -- canonical resolution adoption (#658) -------------------------------------

interface AdoptedLocalEditPlan {
  commands: OutboxCommandInput[]
  notice: string | null
}

function resolvedOperation(resolved: ResolvedPendingEdit) {
  if (!isTrade(resolved.type)) return null
  return {
    instrumentId: resolved.instrumentId ?? '',
    side: resolved.side ?? 'buy',
    units: resolved.units ?? 0,
    unitPrice: resolved.unitPrice ?? 0,
    fee: resolved.fee ?? 0,
  }
}

/**
 * Builds the corrective commands that preserve the local edits the server
 * allows on a canonical Movement/occurrence (#658). Provider-linked Movements
 * keep their financial values (description/category/declared are the allowed
 * local fields the repository accepts); a manual canonical Movement accepts
 * the whole resolved edit. Returns `null` when the canonical rows have not
 * reached the read model yet, so the reservation waits for the next resume.
 */
function buildAdoptedLocalEditPlan(
  canonicalOccurrenceId: string,
  canonicalTransactionId: string,
  decision: StoredDecision,
): Effect.Effect<AdoptedLocalEditPlan | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const transaction = yield* syncStore.serverTransactionEffect(canonicalTransactionId)
    if (!transaction) return null
    const occurrence = yield* syncStore.serverPendingMovementEffect(
      canonicalOccurrenceId,
      decision.ruleId,
      decision.originalOccurrenceDate,
    )
    if (!occurrence || occurrence.id !== canonicalOccurrenceId) return null
    const resolved = decision.resolved
    const localDeclared = decision.transaction.declared === true
    const localDestination = carriesDestination(resolved.type)
      ? (resolved.destinationAccountId ?? null)
      : null
    const localTime = resolved.time ?? null
    const localAccountingMonth = resolved.accountingMonth ?? null
    const operation = resolvedOperation(resolved)
    const currentOperation =
      transaction.instrumentId || transaction.side
        ? {
            instrumentId: transaction.instrumentId ?? '',
            side: transaction.side ?? 'buy',
            units: transaction.units ?? 0,
            unitPrice: transaction.unitPrice ?? 0,
            fee: transaction.fee ?? 0,
          }
        : null
    const sameOperation =
      operation === null
        ? currentOperation === null
        : currentOperation !== null &&
          operation.instrumentId === currentOperation.instrumentId &&
          operation.side === currentOperation.side &&
          operation.units === currentOperation.units &&
          operation.unitPrice === currentOperation.unitPrice &&
          operation.fee === currentOperation.fee &&
          // A template is always in the base currency.
          !transaction.exchange

    const transactionPatch: Record<string, unknown> = {}
    const occurrencePatch: Record<string, unknown> = {}
    let excludedDifference = false
    if (transaction.providerGoverned) {
      if ((transaction.description ?? '') !== resolved.description) {
        transactionPatch.description = resolved.description
      }
      if ((transaction.categoryId ?? null) !== resolved.categoryId) {
        transactionPatch.categoryId = resolved.categoryId
      }
      if (transaction.declared !== localDeclared) transactionPatch.declared = localDeclared
      excludedDifference =
        transaction.type !== resolved.type ||
        transaction.date !== resolved.occurrenceDate ||
        transaction.accountId !== resolved.accountId ||
        (transaction.destinationAccountId ?? null) !== localDestination ||
        transaction.amount !== resolved.signedAmount ||
        (transaction.time ?? null) !== localTime ||
        (transaction.accountingMonth ?? null) !== localAccountingMonth ||
        !sameOperation
      if ((occurrence.description ?? '') !== resolved.description) {
        occurrencePatch.description = resolved.description
      }
      if ((occurrence.categoryId ?? null) !== resolved.categoryId) {
        occurrencePatch.categoryId = resolved.categoryId
      }
    } else {
      if (transaction.accountId !== resolved.accountId) {
        transactionPatch.accountId = resolved.accountId
      }
      if ((transaction.destinationAccountId ?? null) !== localDestination) {
        transactionPatch.destinationAccountId = localDestination
      }
      if ((transaction.categoryId ?? null) !== resolved.categoryId) {
        transactionPatch.categoryId = resolved.categoryId
      }
      if (transaction.type !== resolved.type) transactionPatch.type = resolved.type
      if (transaction.date !== resolved.occurrenceDate) {
        transactionPatch.date = resolved.occurrenceDate
      }
      if ((transaction.description ?? '') !== resolved.description) {
        transactionPatch.description = resolved.description
      }
      if (transaction.amount !== resolved.signedAmount) {
        transactionPatch.amount = resolved.signedAmount
      }
      if ((transaction.time ?? null) !== localTime) transactionPatch.time = localTime
      if (transaction.declared !== localDeclared) transactionPatch.declared = localDeclared
      if ((transaction.accountingMonth ?? null) !== localAccountingMonth) {
        transactionPatch.accountingMonth = localAccountingMonth
      }
      if (!sameOperation) {
        transactionPatch.operation = operation && { ...operation, exchange: null }
      }
      if (occurrence.accountId !== resolved.accountId) {
        occurrencePatch.accountId = resolved.accountId
      }
      if ((occurrence.destinationAccountId ?? null) !== localDestination) {
        occurrencePatch.destinationAccountId = localDestination
      }
      if ((occurrence.categoryId ?? null) !== resolved.categoryId) {
        occurrencePatch.categoryId = resolved.categoryId
      }
      if (occurrence.type !== resolved.type) occurrencePatch.type = resolved.type
      if ((occurrence.description ?? '') !== resolved.description) {
        occurrencePatch.description = resolved.description
      }
      if (occurrence.amount !== resolved.amount) occurrencePatch.amount = resolved.amount
      if ((occurrence.accountingMonth ?? null) !== localAccountingMonth) {
        occurrencePatch.accountingMonth = localAccountingMonth
      }
      if ((occurrence.time ?? null) !== localTime) occurrencePatch.time = localTime
      if (operation) {
        if (occurrence.instrumentId !== operation.instrumentId) {
          occurrencePatch.instrumentId = operation.instrumentId
        }
        if (occurrence.side !== operation.side) occurrencePatch.side = operation.side
        if (occurrence.units !== operation.units) occurrencePatch.units = operation.units
        if (occurrence.unitPrice !== operation.unitPrice) {
          occurrencePatch.unitPrice = operation.unitPrice
        }
        if (occurrence.fee !== operation.fee) occurrencePatch.fee = operation.fee
      } else if (
        occurrence.instrumentId !== undefined ||
        occurrence.side !== undefined ||
        occurrence.units !== undefined ||
        occurrence.unitPrice !== undefined ||
        occurrence.fee !== undefined
      ) {
        occurrencePatch.instrumentId = null
        occurrencePatch.side = null
        occurrencePatch.units = null
        occurrencePatch.unitPrice = null
        occurrencePatch.fee = null
      }
    }

    const commands: OutboxCommandInput[] = []
    if (Object.keys(transactionPatch).length > 0) {
      commands.push({
        action: 'update',
        entityType: 'transaction',
        entityId: canonicalTransactionId,
        baseVersion: transaction.version ?? 1,
        patch: transactionPatch,
      } as OutboxCommandInput)
    }
    if (Object.keys(occurrencePatch).length > 0) {
      commands.push({
        action: 'update',
        entityType: 'pendingMovement',
        entityId: canonicalOccurrenceId,
        baseVersion: occurrence.version ?? 1,
        patch: occurrencePatch,
      } as OutboxCommandInput)
    }
    let notice: string | null = null
    if (commands.length > 0 || excludedDifference) {
      notice = excludedDifference
        ? 'El pendiente ya estaba confirmado; prevalecen los valores del proveedor.'
        : 'El pendiente ya estaba confirmado; se conservaron tus cambios.'
    }
    return { commands, notice }
  })
}

function adoptIfServerConfirmed(
  intentId: string,
  decision: StoredDecision,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const confirmed = yield* syncStore.serverPendingMovementEffect(
      decision.pendingId,
      decision.ruleId,
      decision.originalOccurrenceDate,
    )
    if (!confirmed || confirmed.status !== 'confirmed' || !confirmed.transactionId) return false
    yield* adoptPendingConfirmation(intentId, decision, {
      occurrenceId: confirmed.id,
      transactionId: confirmed.transactionId,
    })
    return true
  })
}

/**
 * Adopts a server-confirmed canonical occurrence/Movement for one durable
 * confirmation (#658). The reservation payload and its queued references move
 * to the canonical ids, a landed optimistic Movement is retired, obsolete
 * steps stop retrying, and exactly-once corrective commands preserve the
 * permitted local edits.
 */
function adoptPendingConfirmation(
  intentId: string,
  decision: StoredDecision,
  resolution: CanonicalResolution,
): Effect.Effect<{ transactionId: string }, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const canonicalOccurrence = resolution.occurrenceId
    const canonicalTransaction = resolution.transactionId
    const txChanged = canonicalTransaction !== decision.transaction.id
    const occurrenceChanged = canonicalOccurrence !== decision.pendingId
    const payloadPatch: IntentPayload = {}
    if (occurrenceChanged) payloadPatch.pendingId = canonicalOccurrence
    if (txChanged) {
      payloadPatch.transactionId = canonicalTransaction
      payloadPatch.adopted = true
    }
    const oldTransaction = txChanged
      ? yield* syncStore.serverTransactionEffect(decision.transaction.id)
      : null
    const retireTransaction = oldTransaction
      ? { id: decision.transaction.id, baseVersion: oldTransaction.version ?? 1 }
      : null
    const preserveEdit = txChanged && decision.edited && !decision.adoptedEditApplied
    let commands: OutboxCommandInput[] = []
    let notice: string | null = null
    let editPublished = false
    if (preserveEdit) {
      const plan = yield* buildAdoptedLocalEditPlan(
        canonicalOccurrence,
        canonicalTransaction,
        decision,
      )
      if (plan) {
        commands = plan.commands
        notice = plan.notice
        editPublished = true
        payloadPatch.adoptedEditPending = false
        payloadPatch.adoptedEditApplied = true
        if (notice) payloadPatch.resolutionNotice = notice
      } else {
        payloadPatch.adoptedEditPending = true
      }
    }
    yield* syncStore.adoptIntentResolutionEffect({
      intentId,
      resolution,
      previous: { occurrenceId: decision.pendingId, transactionId: decision.transaction.id },
      payload: payloadPatch,
      complete: true,
      ...(retireTransaction ? { retireTransaction } : {}),
      ...(editPublished ? { commands, expectedAdoptedEditPending: commands.length > 0 } : {}),
    })
    if (txChanged) {
      yield* syncStore.dropServerEntityEffect('transaction', decision.transaction.id)
    }
    if (occurrenceChanged) {
      yield* syncStore.dropServerEntityEffect('pendingMovement', decision.pendingId)
    }
    yield* syncStore.renderReadModelEffect()
    if (notice && decision.resolutionNotice !== notice) syncStore.notify(notice)
    return { transactionId: canonicalTransaction }
  })
}

/** Publishes the preserved local edit once the canonical rows are available. */
function applyAdoptedLocalEdit(
  intentId: string,
  decision: StoredDecision,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const plan = yield* buildAdoptedLocalEditPlan(
      decision.pendingId,
      decision.transaction.id,
      decision,
    )
    if (!plan) return
    const payloadPatch: IntentPayload = {
      adoptedEditPending: false,
      adoptedEditApplied: true,
    }
    if (plan.notice) payloadPatch.resolutionNotice = plan.notice
    yield* syncStore.adoptIntentResolutionEffect({
      intentId,
      resolution: { occurrenceId: decision.pendingId, transactionId: decision.transaction.id },
      payload: payloadPatch,
      complete: true,
      ...(plan.commands.length > 0
        ? { commands: plan.commands, expectedAdoptedEditPending: true }
        : {}),
    })
    yield* syncStore.renderReadModelEffect()
    if (plan.notice && decision.resolutionNotice !== plan.notice) syncStore.notify(plan.notice)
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
    // Server-confirmed state wins over publishing a stale local identity:
    // reconnect/resume adopts it before any movement or pending update leaves
    // the queue (#658).
    if (yield* adoptIfServerConfirmed(intentId, decision)) return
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
    // References are ids (#624). The pending update bases on the current
    // version, which after a conflict or a restored backup is not the one seen
    // at acceptance: that one only counts when this device has no copy. Without
    // any version the pending row has not been acknowledged yet and the
    // reservation waits instead of inventing a link.
    const pendingVersion =
      useFinancialStateStore().state.pendingMovements.find((item) => item.id === decision.pendingId)
        ?.version ?? decision.pendingVersion
    if (pendingVersion === undefined) return null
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
    pendingUpdatedAt: request.pendingUpdatedAt,
    originalOccurrenceDate: request.originalOccurrenceDate ?? resolved.occurrenceDate,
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
    adopted: payload.adopted === true,
    adoptedEditPending: payload.adoptedEditPending === true,
    adoptedEditApplied: payload.adoptedEditApplied === true,
    resolutionNotice,
  }
}

/**
 * A confirmation of an earlier version, stuck because it took its movement's date as due date.
 * It no longer sends it, so it goes through now, also if the person had tried to discard it.
 */
function refusedForItsDate(view: DurableIntentView, decision: StoredDecision): boolean {
  return (
    !view.intent.discardRequested &&
    decision.originalOccurrenceDate !== decision.resolved.occurrenceDate &&
    stepOf(view, MOVEMENT_STEP)?.state === 'confirmed' &&
    (view.intent.failure === DUE_DATE_TAKEN_MESSAGE ||
      view.intent.failure === PARTIAL_CONFIRMATION_MESSAGE)
  )
}

/**
 * The occurrence a stuck confirmation is sent to again without being asked to, if any. Besides
 * `refusedForItsDate`, the one a restored backup made anew: the server says then whether the
 * movement is gone too (`closeIfUndone`). It is asked once.
 */
function occurrenceToRetry(
  view: DurableIntentView,
  decision: StoredDecision,
): Effect.Effect<string | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (refusedForItsDate(view, decision)) return decision.pendingId
    if (stepOf(view, MOVEMENT_STEP)?.state !== 'confirmed' || !needsExplicitRetry(view)) return null
    if (decision.adoptedEditApplied) return null
    const syncStore = useSyncStore()
    if (yield* syncStore.serverTransactionEffect(decision.transaction.id)) return null
    const occurrence = yield* syncStore.serverPendingMovementEffect(
      decision.pendingId,
      decision.ruleId,
      decision.originalOccurrenceDate,
    )
    return occurrence?.id ?? null
  })
}

/**
 * Forgets a half-done confirmation that another device left without object: it removed the
 * movement, or removed or skipped the occurrence. What the server holds is shown instead.
 */
function closeIfUndone(
  view: DurableIntentView,
  decision: StoredDecision,
  views: readonly DurableIntentView[],
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (stepOf(view, MOVEMENT_STEP)?.state !== 'confirmed' || !needsExplicitRetry(view))
      return false
    const link = stepOf(view, PENDING_STEP)?.state
    if (link === 'queued' || link === 'sending') return false
    const syncStore = useSyncStore()
    const occurrence = yield* syncStore.serverPendingMovementEffect(
      decision.pendingId,
      decision.ruleId,
      decision.originalOccurrenceDate,
    )
    // Without a seen version the occurrence may not have reached the server yet, unless a restored
    // backup took its rule: the movement, if the server has it, stays as an ordinary one.
    const occurrenceGone = occurrence
      ? occurrence.status === 'skipped' || occurrence.status === 'cancelled'
      : decision.pendingVersion !== undefined ||
        (!(yield* syncStore.serverMayHaveEffect('recurringRule', decision.ruleId)) &&
          !views.some(
            ({ intent }) =>
              intent.kind === 'recurringRuleWrite' &&
              isUnresolvedIntent(intent) &&
              intent.targetIds.includes(decision.ruleId),
          ))
    // Only the server's refusal proves the movement gone: right after sending it, this device's
    // copy does not have it either, and reopening the occurrence then would allow a second one.
    const movementGone = view.intent.failure === MOVEMENT_GONE_MESSAGE
    if (!occurrenceGone && !movementGone) return false
    const intentId = view.intent.id
    yield* syncStore.adoptIntentResolutionEffect({
      intentId,
      resolution: { occurrenceId: decision.pendingId, transactionId: null },
      complete: true,
    })
    if (!(yield* syncStore.deleteIntentEffect(intentId))) return false
    yield* syncStore.renderReadModelEffect()
    return true
  })
}

/**
 * Forgets a confirmation whose movement was refused because the server no longer has its account or
 * category. The occurrence is open again, to be confirmed with another.
 */
function abandonIfOrphaned(
  view: DurableIntentView,
  decision: StoredDecision,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (stepOf(view, MOVEMENT_STEP)?.state !== 'failed') return false
    if (yield* hasTemplateReferences(decision.resolved)) return false
    const lost: UnsavedChange = {
      key: rowKey('transaction', decision.transaction.id),
      created: 'transaction',
      name: decision.resolved.description,
      ...(view.intent.failure ? { reason: view.intent.failure } : {}),
    }
    return yield* useSyncStore().abandonIntentEffect(view.intent.id, [lost])
  })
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
