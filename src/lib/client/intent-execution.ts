/**
 * Durable-intent execution at the Pinia edge (ADR-0006): the Promise-facing
 * operations over the Effect storage protocol in `durable-intents.ts`, plus
 * the resume dispatch that drives every owner's step publication.
 *
 * This module owns the protocol mechanics every intent flow shares —
 * accepting an intent durably, publishing/retrying/discarding its steps,
 * refreshing the store's intent state, waking a sync cycle after a publish,
 * and the resume skeleton (list → kind/owner/unresolved filter → owners in
 * a fixed order). Each owner (`instrument-link`, `recurring-write`,
 * `recurring-rule-write`) keeps its domain sequencing: which steps exist,
 * in what order they may publish, and how each command is rebuilt from
 * live state. The sync store keeps only what is its own: the runtime, the
 * cycle, and the reactive intent state these operations refresh.
 *
 * Every operation is guarded the same way (`isReadOnlyDemoActive` or not
 * ready → no-op/null) and never rejects into its caller: failures surface
 * on the store (`lastError`, and a toast where the store used to toast).
 */

import {
  acceptDurableIntent as acceptDurableIntentEffect,
  acceptOrReadDurableIntent,
  cancelIntentStep as cancelIntentStepEffect,
  completeIntentStep as completeIntentStepEffect,
  countDurableWork,
  deleteDurableIntent,
  discardDurableIntent,
  failDurableIntent as failDurableIntentEffect,
  isUnresolvedIntent,
  listDurableIntents,
  markIntentWaiting as markIntentWaitingEffect,
  publishIntentCommands as publishIntentCommandsEffect,
  reopenIntentStep as reopenIntentStepEffect,
  retryDurableIntent,
  type AcceptDurableIntentInput,
  type DurableIntentKind,
  type DurableIntentView,
  type IntentCommandInput,
  type IntentWaitReason,
  type PublishIntentCommandsResult,
} from './durable-intents'
import { isReadOnlyDemoActive } from './demo-source'
import { useToast } from '../../composables/useToast'
import { InvalidCommandError, listAll as listOutbox, type OutboxEntry } from './outbox'
import { errorMessage, useSyncStore } from '../../stores/sync'

type SyncStore = ReturnType<typeof useSyncStore>

/** An intent operation cannot run against a torn-down or demo store. */
function intentStoreReady(store: SyncStore): boolean {
  return !isReadOnlyDemoActive() && store.isReady()
}

/**
 * Surfaces a command that failed to enqueue the same visible way an
 * already-queued command the server rejects is (`lastError`/`showToast`) —
 * never left to reject a caller's promise (audit's transversal guardrail,
 * issue #138; the same contract the sync store applies to plain commands).
 */
function surfaceEnqueueError(store: SyncStore, error: unknown): void {
  const message =
    error instanceof InvalidCommandError
      ? error.message
      : error instanceof Error
        ? `No se pudo encolar el cambio: ${error.message}`
        : 'No se pudo encolar el cambio.'
  store.lastError = message
  store.syncStatus = 'error'
  useToast().showToast(`⚠️ ${message}`)
}

/** Reads the durable intents and their work count without rendering anything. */
async function refreshIntentState(store: SyncStore): Promise<void> {
  store.intents = await store.runStorage(listDurableIntents())
  store.pendingCount = await store.runStorage(countDurableWork())
}

/** Accepts an intent only after its record and fixed targets are durable. */
export async function acceptIntent(
  input: AcceptDurableIntentInput,
): Promise<DurableIntentView | null> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  try {
    const view = await store.runStorage(acceptDurableIntentEffect(input))
    await refreshIntentState(store)
    return view
  } catch (error) {
    surfaceEnqueueError(store, error)
    return null
  }
}

/**
 * Accepts a durable confirmation keyed by the financial action, or returns
 * the record a concurrent tab already wrote. Idempotent by construction.
 */
export async function acceptPendingConfirmation(
  input: AcceptDurableIntentInput & { id: string },
): Promise<DurableIntentView | null> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  try {
    const { view } = await store.runStorage(acceptOrReadDurableIntent(input))
    await refreshIntentState(store)
    return view
  } catch (error) {
    surfaceEnqueueError(store, error)
    return null
  }
}

/** The current intent records, refreshed from IndexedDB. */
export async function listIntents(): Promise<DurableIntentView[]> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return []
  try {
    const views = await store.runStorage(listDurableIntents())
    store.intents = views
    return views
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudieron leer las vinculaciones guardadas.')
    return store.intents
  }
}

/**
 * The resume skeleton's listing half: this device's unresolved intents of
 * one kind, oldest first (storage order). Owners keep their own handling
 * of failed/discarded intents and step sequencing on top of this.
 */
export async function listUnresolvedIntentsOfKind(
  kind: DurableIntentKind,
): Promise<DurableIntentView[]> {
  const store = useSyncStore()
  const views = await listIntents()
  return views.filter(
    (view) =>
      view.intent.kind === kind &&
      view.intent.ownerUserId === store.userId &&
      isUnresolvedIntent(view.intent),
  )
}

/**
 * Publishes the commands of named intent steps atomically with their
 * progress. The owner module decides which commands and in what order;
 * this runs the transaction, refreshes the status, and wakes a cycle.
 */
export async function publishIntentCommands(
  id: string,
  commands: IntentCommandInput[],
): Promise<PublishIntentCommandsResult | null> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  try {
    const result = await store.runStorage(publishIntentCommandsEffect(id, commands))
    await refreshIntentState(store)
    if (result.published.length > 0) void store.syncNow()
    return result
  } catch (error) {
    surfaceEnqueueError(store, error)
    return null
  }
}

/** The still-queued command a named intent step owns, if any. */
export async function findIntentCommand(
  intentId: string,
  step: string,
): Promise<OutboxEntry | null> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  const entries = await store.runStorage(listOutbox())
  return (
    entries.find((entry) => entry.intent?.intentId === intentId && entry.intent.step === step) ??
    null
  )
}

/**
 * Queued private quote configuration for an instrument, if the ordinary
 * editor path already wrote one. The link adopts it instead of publishing
 * a duplicate.
 */
export async function findQueuedUserInstrumentCommand(
  instrumentId: string,
  trackingId: string | null,
): Promise<{ seq: number; commandId: string; action: 'create' | 'update' | 'remove' } | null> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  try {
    const entries = await store.runStorage(listOutbox())
    const match = entries.find((entry) => {
      if (entry.intent) return false
      const command = entry.command
      if (!('entityType' in command) || command.entityType !== 'userInstrument') return false
      if (command.action === 'create') {
        const data = command.data as { id?: unknown; instrumentId?: unknown }
        return data.id === instrumentId || data.instrumentId === instrumentId
      }
      if (command.action === 'remove')
        return command.entityId === instrumentId || command.entityId === trackingId
      return (
        command.action === 'update' &&
        (command.entityId === instrumentId || command.entityId === trackingId)
      )
    })
    return match
      ? {
          seq: match.seq,
          commandId: match.command.commandId,
          action: match.command.action as 'create' | 'update' | 'remove',
        }
      : null
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo leer la configuración pendiente.')
    return null
  }
}

/** The read model already proves a dependency effect; do not resend it. */
export async function completeIntentStep(id: string, step: string): Promise<void> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return
  try {
    await store.runStorage(completeIntentStepEffect(id, step))
    await refreshIntentState(store)
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo confirmar la vinculación.')
  }
}

/** Rebuilds a step whose command disappeared before being acknowledged. */
export async function reopenIntentStep(id: string, step: string): Promise<void> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return
  try {
    await store.runStorage(reopenIntentStepEffect(id, step))
    await refreshIntentState(store)
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo retomar la vinculación.')
  }
}

export async function markIntentWaiting(id: string, reason: IntentWaitReason): Promise<void> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return
  try {
    await store.runStorage(markIntentWaitingEffect(id, reason))
    await refreshIntentState(store)
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo guardar el estado de la vinculación.')
  }
}

export async function failIntent(id: string, message: string): Promise<void> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return
  try {
    await store.runStorage(failDurableIntentEffect(id, message))
    await refreshIntentState(store)
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo guardar el fallo de la vinculación.')
  }
}

export async function cancelIntentStep(id: string, step: string): Promise<void> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return
  try {
    await store.runStorage(cancelIntentStepEffect(id, step))
    await refreshIntentState(store)
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo cancelar el objetivo de la vinculación.')
  }
}

/** Explicit retry: same movement identity, a new command attempt. */
export async function retryIntent(id: string): Promise<DurableIntentView | null> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  try {
    const view = await store.runStorage(retryDurableIntent(id))
    await refreshIntentState(store)
    if (view) {
      await resumeAllIntents()
      if (store.pendingCount > 0) void store.syncNow()
    }
    return view
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo reintentar la vinculación.')
    return null
  }
}

/**
 * Cancels what is still cancellable. An already-claimed request is
 * reconciled by the normal flush before the discard is reported as final.
 */
export async function discardIntent(id: string) {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return null
  try {
    const result = await store.runStorage(discardDurableIntent(id))
    await refreshIntentState(store)
    if (result && !result.finalized) void store.syncNow()
    return result
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo descartar la vinculación.')
    return null
  }
}

/** Forgets a settled intent once it can no longer prevent a duplicate. */
export async function deleteIntent(id: string): Promise<boolean> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return false
  try {
    const deleted = await store.runStorage(deleteDurableIntent(id))
    if (deleted) await refreshIntentState(store)
    return deleted
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo retirar una intención confirmada.')
    return false
  }
}

/**
 * Publishes the pending commands of unresolved intents: links first, then
 * pending confirmations, then rule writes. The owner modules are imported
 * lazily because they import this module (through the sync store) and the
 * cycle breaks at this edge. A failure here never breaks the sync cycle:
 * the intent stays durable and the next startup/reconnection retries it.
 */
export async function resumeAllIntents(): Promise<void> {
  const store = useSyncStore()
  if (!intentStoreReady(store)) return
  try {
    const [
      { resumeInstrumentLinks },
      { resumePendingConfirmations },
      { resumeRecurringRuleWrites },
    ] = await Promise.all([
      import('./instrument-link'),
      import('./recurring-write'),
      import('./recurring-rule-write'),
    ])
    await resumeInstrumentLinks()
    await resumePendingConfirmations()
    await resumeRecurringRuleWrites()
  } catch (error) {
    store.lastError = errorMessage(error, 'No se pudo reanudar un cambio guardado.')
  }
}
