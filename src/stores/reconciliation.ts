import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'

import {
  listReconciliationReviews,
  resolveReconciliationReview,
} from '../lib/client/reconciliation-api'
import { runClientHttp } from '../lib/client/runtime'
import type { ReconciliationReview, ReconciliationReviewDecision } from '../lib/integration-types'
import { isDemoMode } from '../scripts/demo-mode'
import { useSyncStore } from './sync'

/**
 * Pending external records in review (#664). The store owns the generic
 * read/resolve calls; the Data inbox only paints them and lets the server
 * apply every decision through the common reconciliation service.
 */
export const useReconciliationStore = defineStore('reconciliation', () => {
  const reviews = shallowRef<ReconciliationReview[]>([])
  const loaded = ref(false)
  const busyOperationId = ref<string | null>(null)
  /** Why the list could not be read; `error` is why a decision was not applied. */
  const loadError = ref('')
  const error = ref('')
  const notice = ref('')

  // Reads overlap (every finished sync asks for one): an answer older than the
  // last one applied, or than the last decision, must not bring a row back.
  let requested = 0
  let applied = 0

  async function load(): Promise<void> {
    if (isDemoMode()) {
      reviews.value = []
      loaded.value = true
      return
    }
    const sync = useSyncStore()
    // Offline there is nothing to ask; whoever shows the list asks again later.
    if (sync.connection === 'offline') {
      loadError.value = ''
      return
    }
    const request = ++requested
    try {
      const listed = await runClientHttp(listReconciliationReviews())
      if (request < applied) return
      applied = request
      reviews.value = listed
      loadError.value = ''
      loaded.value = true
    } catch (failure) {
      if (request < applied || (sync.connection as string) === 'offline') return
      applied = request
      loadError.value =
        failure instanceof Error
          ? failure.message
          : 'No se pudieron cargar las operaciones pendientes.'
    }
  }

  async function resolve(
    operationId: string,
    decision: ReconciliationReviewDecision,
  ): Promise<boolean> {
    if (busyOperationId.value) return false
    busyOperationId.value = operationId
    error.value = ''
    notice.value = ''
    try {
      const sync = useSyncStore()
      await sync.flush()
      await runClientHttp(resolveReconciliationReview(operationId, decision))
      await sync.refreshFromServer().catch(() => undefined)
      applied = requested + 1
      reviews.value = reviews.value.filter((review) => review.operation.id !== operationId)
      notice.value = 'Operación conciliada.'
      await load()
      return true
    } catch (failure) {
      error.value =
        failure instanceof Error ? failure.message : 'No se pudo conciliar la operación.'
      return false
    } finally {
      busyOperationId.value = null
    }
  }

  return {
    reviews,
    loadError,
    loaded,
    busyOperationId,
    error,
    notice,
    load,
    resolve,
  }
})
