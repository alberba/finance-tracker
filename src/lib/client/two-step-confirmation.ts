/**
 * Confirmations that an earlier version of the app left on this device. It sent the movement first
 * and, once the server had it, a second command that linked it to its occurrence; now both go in
 * one (`confirmOccurrence`). What had not left yet is converted to that command. What had, ends as
 * it began: the movement may be on the server, and another device may even have removed it since,
 * so only the link is sent and no movement is written again.
 *
 * Nothing creates these records any more: once no device can hold one, this module goes away.
 */

import { Cause, Effect } from 'effect'

import { carriesDestination, isTrade } from '../../domain/transactions/movement-types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { awaitQueuedCreate, type IntentionError } from './command-mapping'
import {
  acceptedOccurrence,
  confirmOccurrenceCommand,
  findDraftPending,
  lostOccurrence,
  projectDecision,
  transactionWithSymbol,
  type StoredDecision,
} from './confirmation-decision'
import {
  intentProgressId,
  readIntentSteps,
  refreshed,
  withQueueDb,
  type DurableIntentRecord,
  type DurableIntentView,
  type IntentProgressRecord,
} from './durable-intents'
import {
  COMMANDS_STORE,
  INTENTS_STORE,
  INTENT_PROGRESS_STORE,
  mayHaveLeft,
  parseOutboxCommand,
  type OutboxCommandInput,
  type OutboxEntry,
} from './outbox'
import { awaitInstrumentTracking, needsExplicitRetry, stepOf } from './recurring-intent-support'
import type { ClientRuntimeServices } from './runtime'
import { requestToPromise, txDone, type ClientStorageError, type ClientStorage } from './storage'

const MOVEMENT_STEP = 'movement'
const PENDING_STEP = 'pending'

export const PARTIAL_CONFIRMATION_MESSAGE =
  'El movimiento se guardó sin enlazar con su pendiente; reintenta, no se duplicará.'

/** How the server refused a confirmation dated on another due date, before it kept its own. */
const DUE_DATE_TAKEN_MESSAGE = 'Ya existe una ocurrencia para esa regla y fecha.'

/** How the server refuses to link a movement that it no longer has. */
const MOVEMENT_GONE_MESSAGE = 'El movimiento indicado no existe o no pertenece al usuario.'

/** Whether it was accepted in two steps and its movement may have left: only the link is missing. */
export const isTwoStep = (view: DurableIntentView): boolean =>
  stepOf(view, MOVEMENT_STEP) !== undefined

/**
 * Turns a two-step confirmation whose movement never left into one of a single `step`, in its same
 * place in the queue and with what the person edited since. Returns whether it did. It is decided
 * in the transaction that writes it, so no tab can be sending the movement meanwhile.
 */
export const convertUnsent = (
  intentId: string,
  decision: StoredDecision,
  step: string,
): Effect.Effect<boolean, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo actualizar una confirmación guardada.', async (db) => {
    const tx = db.transaction([COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    const converted = await convertInTransaction(tx, intentId, decision, step)
    await done
    return converted
  })

async function convertInTransaction(
  tx: IDBTransaction,
  intentId: string,
  decision: StoredDecision,
  step: string,
): Promise<boolean> {
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const intent = (await requestToPromise(
    tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  const steps = await readIntentSteps(progressStore, intentId)
  const movement = steps.find((item) => item.step === MOVEMENT_STEP)
  if (!intent || !movement || movement.state === 'confirmed' || movement.state === 'sending') {
    return false
  }
  let commandId: string | null = null
  if (movement.state === 'queued') {
    const entry =
      movement.seq === null
        ? undefined
        : ((await requestToPromise(
            commandStore.get(movement.seq) as IDBRequest<OutboxEntry | undefined>,
          )) as OutboxEntry | undefined)
    if (!entry || mayHaveLeft(entry) || entry.intent?.intentId !== intentId) return false
    if (entry.command.action !== 'create') return false
    const command = parseOutboxCommand(confirmOccurrenceCommand(decision, entry.command.data))
    commandId = command.commandId
    commandStore.put({ ...entry, command, intent: { intentId, step } } satisfies OutboxEntry)
  }
  for (const { id } of steps) progressStore.delete(id)
  const single: IntentProgressRecord = {
    ...movement,
    id: intentProgressId(intentId, step),
    step,
    commandId,
  }
  progressStore.put(single)
  tx.objectStore(INTENTS_STORE).put(refreshed(intent, [single]))
  return true
}

/** Carries on with a confirmation whose movement may have left; `publish`, sending its link. */
export function resumeTwoStep(
  view: DurableIntentView,
  stored: StoredDecision,
  views: readonly DurableIntentView[],
  { publish, downloaded }: { publish: boolean; downloaded: boolean },
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const intentId = view.intent.id
    let decision = stored
    if (downloaded && (yield* closeIfUndone(view, decision, views))) return
    const occurrenceId = downloaded ? yield* occurrenceToRetry(view, decision) : null
    if (occurrenceId) {
      const previous = { occurrenceId: decision.pendingId }
      // Its edit is an old one: if another device fulfilled the occurrence since, that stands.
      decision = { ...decision, pendingId: occurrenceId, adoptedEditApplied: true }
      yield* syncStore.adoptIntentResolutionEffect({
        intentId,
        resolution: { occurrenceId, transactionId: null },
        previous,
        payload: { adoptedEditApplied: true },
      })
      yield* syncStore.retryIntentEffect(intentId)
    } else if (view.intent.failure || view.intent.discardRequested) {
      // It waits for the person's retry. The server may still show the occurrence open, and
      // leaving it so would offer a second confirmation.
      if (stepOf(view, MOVEMENT_STEP)?.state === 'confirmed') reconcileConfirmedLink(decision)
      return
    }
    projectDecision(decision)
    if (publish) yield* publishLink(intentId, decision)
  })
}

/** Keeps the movement, already saved, and says what is missing. */
export function keepUnlinkedMovement(
  intentId: string,
  decision: StoredDecision,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  reconcileConfirmedLink(decision)
  return useSyncStore().failIntentEffect(intentId, PARTIAL_CONFIRMATION_MESSAGE)
}

/** Sends the link, once the server has acknowledged the movement it names. */
export function publishLink(
  intentId: string,
  decision: StoredDecision,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  const publish = Effect.gen(function* () {
    const syncStore = useSyncStore()
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view || stepOf(view, MOVEMENT_STEP)?.state !== 'confirmed') return
    if (stepOf(view, PENDING_STEP)?.state !== 'pending') return
    const command = yield* buildLinkCommand(decision)
    if (!command) {
      yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
      return
    }
    yield* syncStore.publishIntentCommandsEffect(intentId, [{ step: PENDING_STEP, command }])
  })
  // A transient failure leaves it as it was: the next resume tries again.
  return publish.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.void,
    ),
  )
}

function buildLinkCommand(
  decision: StoredDecision,
): Effect.Effect<OutboxCommandInput | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const { resolved, ruleId } = decision
    // The current version: after a conflict or a restored backup it is not the one seen at
    // acceptance, which only counts when this device has no copy. Without any, it waits.
    const baseVersion =
      useFinancialStateStore().state.pendingMovements.find((item) => item.id === decision.pendingId)
        ?.version ?? decision.pendingVersion
    if (baseVersion === undefined) return null
    if (carriesDestination(resolved.type) && !resolved.destinationAccountId) return null
    yield* awaitQueuedCreate('recurringRule', ruleId)
    yield* awaitQueuedCreate('account', resolved.accountId)
    if (resolved.destinationAccountId) {
      yield* awaitQueuedCreate('account', resolved.destinationAccountId)
    }
    if (resolved.categoryId) yield* awaitQueuedCreate('category', resolved.categoryId)
    if (isTrade(resolved.type)) yield* awaitInstrumentTracking(resolved.instrumentId)
    return {
      action: 'update',
      entityType: 'pendingMovement',
      entityId: decision.pendingId,
      baseVersion,
      patch: {
        recurringRuleId: ruleId,
        ...acceptedOccurrence(decision),
        transactionId: decision.transaction.id,
        status: 'confirmed',
      },
    }
  })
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
    // Only the server's refusal proves the movement gone: right after sending it, this device's
    // copy does not have it either, and reopening the occurrence then would allow a second one.
    const movementGone = view.intent.failure === MOVEMENT_GONE_MESSAGE
    if (!movementGone && !(yield* lostOccurrence(decision, views))) return false
    const syncStore = useSyncStore()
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
