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
  const loading = ref(false)
  const loaded = ref(false)
  const busyOperationId = ref<string | null>(null)
  const error = ref('')
  const notice = ref('')

  async function load(): Promise<void> {
    if (isDemoMode()) {
      reviews.value = []
      loaded.value = true
      return
    }
    if (loading.value) return
    loading.value = true
    error.value = ''
    try {
      reviews.value = await runClientHttp(listReconciliationReviews())
      loaded.value = true
    } catch (failure) {
      error.value =
        failure instanceof Error
          ? failure.message
          : 'No se pudieron cargar las operaciones pendientes.'
    } finally {
      loading.value = false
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
    loading,
    loaded,
    busyOperationId,
    error,
    notice,
    load,
    resolve,
  }
})
