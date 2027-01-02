import { useRecurringStore } from '../../src/stores/recurring'
import {
  COMMANDS_STORE,
  INTENTS_STORE,
  INTENT_PROGRESS_STORE,
  type OutboxEntry,
} from '../../src/lib/client/outbox'
import type { IntentProgressRecord } from '../../src/lib/client/durable-intents'
import { requestToPromise, txDone } from '../../src/lib/client/storage'
import { listAll, listDurableIntents, openStorage } from './client-storage'

/**
 * Confirms a pending and leaves it stored as the versions before `confirmOccurrence` did: the
 * `create` of its movement in the queue and a second step, its link, still to do. `sent`: the
 * movement may already have left: in flight as versions without `sentAt` left it, or `waiting` for
 * a retry. Returns the movement's id.
 */
export async function confirmInTwoSteps(
  userId: string,
  pendingId: string,
  edit?: Parameters<ReturnType<typeof useRecurringStore>['confirmPending']>[1],
  { sent = true }: { sent?: boolean | 'waiting' } = {},
): Promise<string> {
  const outcome = await useRecurringStore().confirmPending(pendingId, edit)
  if (!outcome.accepted) throw new Error('No se aceptó la confirmación')
  const storage = await openStorage(userId)
  try {
    const { intent, steps } = (await listDurableIntents(storage)).find(({ intent }) =>
      intent.targetIds.includes(pendingId),
    )!
    const entry = (await listAll(storage)).find((item) => item.intent?.intentId === intent.id)!
    if (entry.command.action !== 'confirmOccurrence') throw new Error('No hay nada que convertir')
    const { commandId, transaction } = entry.command
    const step = (name: string, fields: Partial<IntentProgressRecord>) => ({
      ...steps[0],
      id: `${intent.id}:${name}`,
      step: name,
      ...fields,
    })
    const tx = storage.outbox.transaction(
      [COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE],
      'readwrite',
    )
    const progress = tx.objectStore(INTENT_PROGRESS_STORE)
    progress.delete(steps[0].id)
    progress.add(step('movement', { state: sent === true ? 'sending' : 'queued' }))
    progress.add(step('pending', { state: 'pending', commandId: null, seq: null, attempt: 0 }))
    tx.objectStore(COMMANDS_STORE).put({
      ...entry,
      command: { commandId, action: 'create', entityType: 'transaction', data: transaction },
      intent: { intentId: intent.id, step: 'movement' },
      ...(sent === 'waiting' ? { sentAt: entry.enqueuedAt } : {}),
    } satisfies OutboxEntry)
    await requestToPromise(progress.count())
    await txDone(tx)
  } finally {
    storage.close()
  }
  return outcome.transactionId
}
