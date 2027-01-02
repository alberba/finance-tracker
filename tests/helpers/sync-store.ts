import type { OutboxCommandInput } from '../../src/lib/client/outbox'
import type { useSyncStore } from '../../src/stores/sync'

/** Queues a command as a store action does: its effect, run at the sync store's edge. */
export const enqueueCommand = (
  store: ReturnType<typeof useSyncStore>,
  command: OutboxCommandInput,
) => store.runIntention(store.enqueueCommandEffect(command), null)
