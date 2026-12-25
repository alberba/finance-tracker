import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'

import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { useDataStore } from '../../../stores/data'
import { useSyncStore } from '../../../stores/sync'
import { syncView, type SyncDot, type SyncView } from '../../../lib/sync-status'
import { queueRows, type QueueRow } from './view-model'

/** The colour of the dot beside the sync state. */
export const SYNC_DOT_CLASS: Record<SyncDot, string> = {
  ok: 'bg-gain',
  pending: 'bg-accent',
  idle: 'bg-soft',
}

export interface DataSync {
  /** The demo keeps its data in the browser and has no server to sync with. */
  demo: boolean
  view: ComputedRef<SyncView>
  /** What waits in the outbox, refreshed when the count or the state changes. */
  queue: Ref<QueueRow[]>
  syncing: ComputedRef<boolean>
  syncNow: () => void
  /** «Restablecer demo»: vacía la cola local y vuelve al ejemplo (#606). */
  resetDemo: () => Promise<void>
}

/** The state of «Sincronización». «hace 12 s» ticks every 5 s. */
export function useDataSync(): DataSync {
  const syncStore = useSyncStore()
  const { connection, syncStatus, pendingCount, failedIntentCount, lastCheckedAt } =
    storeToRefs(syncStore)
  const demo = !useDataStore().backsUpServerData
  const { currency } = useMoneyFormatter()

  const now = ref(Date.now())
  let ticker: ReturnType<typeof setInterval> | undefined
  onMounted(() => (ticker = setInterval(() => (now.value = Date.now()), 5000)))
  onBeforeUnmount(() => clearInterval(ticker))

  const view = computed(() =>
    syncView({
      demo,
      online: connection.value === 'online',
      status: syncStatus.value,
      failed: failedIntentCount.value > 0,
      pendingCount: pendingCount.value,
      lastCheckedAt: lastCheckedAt.value,
      now: now.value,
    }),
  )

  const queue = ref<QueueRow[]>([])
  watch(
    [pendingCount, syncStatus, currency],
    async () => {
      queue.value =
        pendingCount.value > 0 ? queueRows(await syncStore.listPending(), currency.value) : []
    },
    { immediate: true },
  )

  return {
    demo,
    view,
    queue,
    syncing: computed(() => syncStatus.value === 'syncing'),
    syncNow: () => void syncStore.syncNow(),
    resetDemo: () => syncStore.resetDemo(),
  }
}
