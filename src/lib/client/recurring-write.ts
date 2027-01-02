/**
 * Durable recurring writes: confirming a pending movement (#492).
 *
 * The caller (the recurring store) makes the financial decision: it resolves the edit, validates it
 * and builds the movement. This module keeps that decision in this browser, sends it and settles
 * it. Rules, occurrences and their calendar live in its sibling `recurring-rule-write.ts` (#493);
 * what earlier versions left half done, in `two-step-confirmation.ts`.
 *
 * Boundary (ADR-0006, #625): this module returns effects; the recurring store's actions run them
 * through the sync store's runner and show their typed failures.
 *
 * Guarantees:
 * - The occurrence and its movement travel in one command (`confirmOccurrence`): the server writes
 *   both or neither, so a refusal leaves nothing saved and the occurrence open.
 * - There is one reservation per pending (its intent id derives from the pending's), written in the
 *   same transaction as the command. A second tab or a reload reads it instead of deciding again.
 * - If another device fulfilled the occurrence first, the server answers with its movement: it
 *   takes the place of this one, and the edit the person made here goes over it (#658).
 * - Once the server has answered, the reservation is forgotten: the occurrence says the rest.
 */

import { Cause, Effect } from 'effect'

import type { ResolvedPendingEdit } from '../../domain/recurring/pending'
import { carriesDestination, isTrade } from '../../domain/transactions/movement-types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import type { IntentionError } from './command-mapping'
import {
  confirmOccurrenceCommand,
  decodeDecision,
  encodeDecision,
  lostOccurrence,
  projectDecision,
  revertProjection,
  type ConfirmationDecision,
  type StoredDecision,
} from './confirmation-decision'
import type { ClientRuntimeServices } from './runtime'
import { isReadOnlyDemoActive } from './demo-source'
import {
  isUnresolvedIntent,
  type DurableIntentKind,
  type DurableIntentRecord,
  type DurableIntentView,
  type IntentCommandInput,
  type IntentPayload,
} from './durable-intents'
import { buildMovementData, movementFingerprint } from './movement-commands'
import { movementPublicationWriterId } from './movement-publication'
import type { OutboxCommandInput } from './outbox'
import {
  RECONCILING_MESSAGE,
  hasTemplateReferences,
  needsExplicitRetry,
  payloadText,
  stepOf,
} from './recurring-intent-support'
import {
  convertUnsent,
  isTwoStep,
  keepUnlinkedMovement,
  PARTIAL_CONFIRMATION_MESSAGE,
  publishLink,
  resumeTwoStep,
} from './two-step-confirmation'
import { rowKey, type UnsavedChange } from './unsaved-changes'

type PendingConfirmationFailureReason = 'invalid' | 'not-found' | 'storage' | 'reconciling'

export type PendingConfirmationOutcome =
  | { accepted: true; transactionId: string }
  | { accepted: false; reason: PendingConfirmationFailureReason; message?: string }

interface PendingConfirmationDiscard {
  discarded: boolean
  /** The movement was already saved: it is kept. */
  keptMovement: boolean
  message?: string
}

const PENDING_CONFIRMATION_KIND = 'pendingConfirmation' as const
const CONFIRM_STEP = 'confirm'
const INTENT_PREFIX = 'pendingConfirmation:'

/**
 * The reservation's durable name. Derived from the pending's own identity
 * (ADR 0001), so two tabs confirming the same pending agree on one record.
 */
const pendingConfirmationIntentId = (pendingId: string): string => `${INTENT_PREFIX}${pendingId}`

// -- public interface ---------------------------------------------------------

/**
 * Accepts a pending confirmation. Resolves once the reservation and its command are durable and the
 * confirmation is shown; it never waits for the server. Without an authenticated sync runtime
 * (demo or fixtures) it only shows it.
 */
export function confirmPendingMovement(
  request: ConfirmationDecision,
): Effect.Effect<PendingConfirmationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const ownerUserId = syncStore.userId
    if (isReadOnlyDemoActive() || !ownerUserId) {
      projectDecision(request)
      return { accepted: true, transactionId: request.transaction.id }
    }

    const earlier = yield* findConfirmation(request.pendingId)
    if (earlier && isTwoStep(earlier)) return yield* retryPendingConfirmation(request.pendingId)
    // A refused one saved nothing: this one decides.
    if (earlier && needsExplicitRetry(earlier)) {
      yield* syncStore.abandonIntentEffect(earlier.intent.id, [])
    }

    const command = yield* buildConfirmation(request)
    const accepted = yield* syncStore.acceptPendingConfirmationEffect({
      id: pendingConfirmationIntentId(request.pendingId),
      kind: PENDING_CONFIRMATION_KIND,
      ownerUserId,
      targetIds: [request.pendingId],
      steps: [CONFIRM_STEP],
      payload: encodeDecision(request),
      ...(command ? { commands: [command] } : { waitingFor: 'private-configuration' as const }),
    })
    if (!accepted) {
      return { accepted: false, reason: 'storage', message: syncStore.lastError ?? undefined }
    }
    const stored = decodeDecision(accepted.intent.payload)
    if (accepted.intent.ownerUserId !== ownerUserId || !stored) {
      return {
        accepted: false,
        reason: 'storage',
        message: 'No se pudo leer la confirmación guardada.',
      }
    }
    if (accepted.intent.discardRequested) {
      return { accepted: false, reason: 'reconciling', message: RECONCILING_MESSAGE }
    }
    projectDecision(stored)
    return { accepted: true, transactionId: stored.transaction.id }
  })
}

/**
 * Carries on with every accepted confirmation. Called at startup, on reconnection and after a
 * catalog/config confirmation; it never decides the financial values again. `publish: false` keeps
 * the startup projection offline-safe while the full bootstrap/pull runs first. `downloaded` says
 * the server's state was just read: only then is a confirmation given up, because an old copy, or
 * none, would take what it lacks for removed.
 */
export function resumePendingConfirmations({
  publish = true,
  downloaded = false,
}: { publish?: boolean; downloaded?: boolean } = {}): Effect.Effect<
  void,
  IntentionError,
  ClientRuntimeServices
> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return
    const syncStore = useSyncStore()
    if (!syncStore.userId) return
    const views = yield* listConfirmations()
    for (const view of views) {
      const { intent } = view
      if (intent.kind !== PENDING_CONFIRMATION_KIND) continue
      if (intent.ownerUserId !== syncStore.userId) continue
      const decision = decodeDecision(intent.payload)
      if (!isUnresolvedIntent(intent)) {
        if (intent.state !== 'confirmed' || !decision) continue
        if (!decision.adoptedEditPending) yield* syncStore.deleteIntentEffect(intent.id)
        // Only the download tells which of its fields belong to a provider.
        else if (downloaded) yield* applyAdoptedLocalEdit(intent.id, decision)
        continue
      }
      if (!decision) {
        // An unreadable stored request can never rebuild its command: it fails
        // visibly instead of being skipped on every resume forever.
        yield* syncStore.failIntentEffect(intent.id, 'No se pudo leer el cambio guardado.')
        continue
      }
      if (isTwoStep(view)) {
        yield* resumeTwoStep(view, decision, views, { publish, downloaded })
        continue
      }
      if (downloaded && (yield* abandonIfLost(view, decision, views))) continue
      // Once queued, the queue itself shows it.
      if (!isReadyToSend(view)) continue
      projectDecision(decision)
      if (publish) yield* publishConfirmation(intent.id, decision)
    }
  })
}

/** Explicit retry of a refused or discarded confirmation: same decision, same movement id. */
export function retryPendingConfirmation(
  pendingId: string,
): Effect.Effect<PendingConfirmationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    if (isReadOnlyDemoActive() || !syncStore.userId) return { accepted: false, reason: 'not-found' }
    const view = yield* findConfirmation(pendingId)
    if (!view) return { accepted: false, reason: 'not-found' }
    const decision = decodeDecision(view.intent.payload)
    if (!decision) return { accepted: false, reason: 'storage' }
    if (view.intent.discardRequested) {
      return { accepted: false, reason: 'reconciling', message: RECONCILING_MESSAGE }
    }
    const intentId = view.intent.id
    if (!(yield* syncStore.retryIntentEffect(intentId))) {
      return { accepted: false, reason: 'storage', message: syncStore.lastError ?? undefined }
    }
    projectDecision(decision)
    yield* isTwoStep(view)
      ? publishLink(intentId, decision)
      : publishConfirmation(intentId, decision)
    return { accepted: true, transactionId: decision.transaction.id }
  })
}

/**
 * Discards a confirmation that has not been sent, or that was refused: the occurrence is open
 * again. One already saved is never reverted, and one on its way is reported as such.
 */
export function discardPendingConfirmation(
  pendingId: string,
): Effect.Effect<PendingConfirmationDiscard, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    if (isReadOnlyDemoActive() || !syncStore.userId) return { discarded: true, keptMovement: false }
    const view = yield* findConfirmation(pendingId)
    if (!view) return { discarded: true, keptMovement: false }
    const intentId = view.intent.id
    const decision = decodeDecision(view.intent.payload)
    const result = yield* syncStore.discardIntentEffect(intentId)
    if (!result?.finalized) {
      return {
        discarded: false,
        keptMovement: (result?.kept ?? 0) > 0,
        message: result
          ? RECONCILING_MESSAGE
          : (syncStore.lastError ?? 'No se pudo descartar la confirmación.'),
      }
    }
    if (result.kept > 0) {
      if (!isTwoStep(view) || !decision) return { discarded: true, keptMovement: true }
      yield* keepUnlinkedMovement(intentId, decision)
      return { discarded: true, keptMovement: true, message: PARTIAL_CONFIRMATION_MESSAGE }
    }
    if (decision) revertProjection(decision)
    yield* syncStore.deleteIntentEffect(intentId)
    return { discarded: true, keptMovement: false }
  })
}

// -- reservations -------------------------------------------------------------

/** The saved intents, with what an earlier version had not sent yet already in one step. */
function listConfirmations(): Effect.Effect<
  DurableIntentView[],
  IntentionError,
  ClientRuntimeServices
> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const views = yield* syncStore.listIntentsEffect()
    let converted = false
    for (const view of views) {
      if (view.intent.kind !== PENDING_CONFIRMATION_KIND || !isTwoStep(view)) continue
      const decision = decodeDecision(view.intent.payload)
      if (decision && (yield* convertUnsent(view.intent.id, decision, CONFIRM_STEP)))
        converted = true
    }
    return converted ? yield* syncStore.listIntentsEffect() : views
  })
}

/**
 * The reservation for an occurrence id. The server may hold the occurrence under another id than
 * the one the reservation was born with (#658): its payload and targets follow, its key does not.
 */
function findConfirmation(
  pendingId: string,
): Effect.Effect<DurableIntentView | undefined, IntentionError, ClientRuntimeServices> {
  return Effect.map(
    listConfirmations(),
    (views) =>
      views.find((view) => view.intent.id === pendingConfirmationIntentId(pendingId)) ??
      views.find(
        ({ intent }) =>
          intent.kind === PENDING_CONFIRMATION_KIND && intent.targetIds.includes(pendingId),
      ),
  )
}

const isReadyToSend = ({ intent, steps }: DurableIntentView): boolean =>
  !intent.failure && !intent.discardRequested && steps.some((step) => step.state === 'pending')

// -- publication --------------------------------------------------------------

/**
 * The command of a confirmation, or `null` while it has to wait: for a reference, or for the
 * occurrence itself, which the server must receive before. A reference that cannot be resolved is
 * never a reason to report the confirmation as failed.
 */
function buildConfirmation(
  decision: ConfirmationDecision,
): Effect.Effect<IntentCommandInput | null, IntentionError, ClientRuntimeServices> {
  const { transaction } = decision
  const build = Effect.gen(function* () {
    const movement = yield* buildMovementData(transaction, useFinancialStateStore().currency)
    if (!movement) return null
    if (!(yield* useSyncStore().serverMayHaveEffect('pendingMovement', decision.pendingId)))
      return null
    return {
      step: CONFIRM_STEP,
      command: confirmOccurrenceCommand(decision, movement),
      publication: {
        id: transaction.id,
        status: 'active' as const,
        type: transaction.type,
        instrumentId: transaction.instrumentId ?? null,
        unlinked: false,
        origin: 'movement' as const,
        fingerprint: movementFingerprint(transaction),
        writerId: movementPublicationWriterId(),
      },
    }
  })
  return build.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.succeed(null),
    ),
  )
}

/** Queues a confirmation that was waiting, or that the person retries. */
function publishConfirmation(
  intentId: string,
  decision: StoredDecision,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const command = yield* buildConfirmation(decision)
    if (command) yield* syncStore.publishIntentCommandsEffect(intentId, [command])
    else yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
  })
}

/**
 * Gives up a confirmation the server can never take, and says so: another device skipped or removed
 * its occurrence, or the server no longer has its account or category. Nothing of it was saved.
 */
function abandonIfLost(
  view: DurableIntentView,
  decision: StoredDecision,
  views: readonly DurableIntentView[],
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const state = stepOf(view, CONFIRM_STEP)?.state
    // In the queue, the server's answer tells it once, with any edit made before.
    if (state === 'queued' || state === 'sending' || view.intent.discardRequested) return false
    let reason = yield* lostOccurrence(decision, views)
    if (!reason) {
      if (state !== 'failed' || (yield* hasTemplateReferences(decision.resolved))) return false
      reason = view.intent.failure
    }
    const lost: UnsavedChange = {
      key: rowKey('transaction', decision.transaction.id),
      created: 'transaction',
      name: decision.resolved.description,
      ...(reason ? { reason } : {}),
    }
    return yield* useSyncStore().abandonIntentEffect(view.intent.id, [lost])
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
