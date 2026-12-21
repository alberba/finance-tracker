import { observeReportOutcome } from '../lib/client/report-observations'
import { computed, reactive, shallowRef } from 'vue'
import type {
  IntegrationConnectionState,
  IntegrationDuplicateResolution,
  IntegrationPreview,
  IntegrationSyncCounts,
} from '../lib/integration-types'
import { runClientHttp } from '../lib/client/runtime'
import { requestBitvavo } from '../lib/client/bitvavo-api'
import { useReconciliationStore } from '../stores/reconciliation'
import { useSyncStore } from '../stores/sync'

export function useBitvavoImport() {
  const sync = useSyncStore()
  const form = reactive({
    apiKey: '',
    apiSecret: '',
    accountId: '',
    startDate: '',
    timeZone: 'Europe/Madrid',
  })
  const destinations = shallowRef<Array<{ id: string; name: string }>>([])
  const configured = shallowRef(false)
  const connection = shallowRef<IntegrationConnectionState | null>(null)
  const busy = shallowRef(false)
  const error = shallowRef('')
  const notice = shallowRef('')
  const preview = shallowRef<IntegrationPreview | null>(null)
  const resolutions = reactive<Record<string, string>>({})
  const canConfirm = computed(
    () =>
      Boolean(preview.value) &&
      preview.value!.operations.every(
        (op) =>
          op.compatibility === 'incompatible' ||
          op.alreadyImported ||
          !op.candidates.length ||
          resolutions[op.externalId] !== undefined,
      ),
  )

  function request<T = Record<string, unknown>>(
    body?: object,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'POST',
  ): Promise<T> {
    return runClientHttp(requestBitvavo<T>(body, method))
  }
  async function perform(work: () => Promise<void>) {
    if (busy.value) return
    busy.value = true
    error.value = ''
    notice.value = ''
    try {
      await work()
    } catch (failure) {
      error.value =
        failure instanceof Error ? failure.message : 'No se pudo completar la operación.'
    } finally {
      busy.value = false
    }
  }
  async function refresh() {
    const result = await request<{
      configured: boolean
      destinations?: Array<{ id: string; name: string }>
      connection?: IntegrationConnectionState | null
    }>(undefined, 'GET')
    configured.value = result.configured
    destinations.value = result.destinations || []
    connection.value = result.connection ?? null
    if (result.connection) {
      const settings = result.connection.settings ?? {}
      Object.assign(form, {
        accountId: result.connection.accountId ?? '',
        startDate: typeof settings.startDate === 'string' ? settings.startDate : form.startDate,
        timeZone: typeof settings.timeZone === 'string' ? settings.timeZone : form.timeZone,
      })
    }
  }
  async function load() {
    await perform(refresh)
  }
  async function connect() {
    await perform(async () => {
      await sync.flush()
      // Empty key fields keep the stored credential.
      const { apiKey, apiSecret, ...settings } = form
      const replacing = Boolean(apiKey || apiSecret)
      await request({ ...settings, ...(replacing ? { apiKey, apiSecret } : {}) }, 'PUT')
      form.apiKey = ''
      form.apiSecret = ''
      preview.value = null
      await refresh()
      // A zone change rewrites the local date and time of imported movements.
      await sync.refreshFromServer()
      notice.value = replacing
        ? 'Conexión validada. Las credenciales se han cifrado en el servidor.'
        : 'Configuración guardada.'
    })
  }
  /** Runs a sync and always reloads the state, so a failure shows as the last attempt. */
  async function runSync(action: 'sync' | 'retrySkipped') {
    if (busy.value) return
    observeReportOutcome('data', 'import-running')
    await perform(async () => {
      try {
        await sync.flush()
        const result = await request<{ counts: IntegrationSyncCounts }>({ action })
        await sync.refreshFromServer()
        const { created, updated, unchanged, skipped } = result.counts
        observeReportOutcome('data', skipped > 0 ? 'import-skipped' : 'import-complete')
        notice.value = `Sincronización completada: ${created} creadas, ${updated} actualizadas, ${unchanged} sin cambios y ${skipped} omitidas.`
      } catch (failure) {
        observeReportOutcome('data', 'import-failed')
        throw failure
      } finally {
        await refresh().catch(() => undefined)
      }
    })
  }
  const synchronize = () => runSync('sync')
  const retrySkipped = () => runSync('retrySkipped')
  async function disconnect() {
    await perform(async () => {
      await request(undefined, 'DELETE')
      configured.value = false
      connection.value = null
      preview.value = null
      notice.value = 'Bitvavo desconectado. Los movimientos importados se conservan.'
    })
  }
  async function generatePreview() {
    await perform(async () => {
      await sync.flush()
      const result = await request<IntegrationPreview>({ action: 'preview' })
      for (const key of Object.keys(resolutions)) delete resolutions[key]
      preview.value = result
    })
  }
  function resolutionPayload(): IntegrationDuplicateResolution[] {
    const current = preview.value
    if (!current) return []
    return Object.entries(resolutions).map(([externalId, choice]) => {
      if (!choice) return { externalId, transactionId: null }
      const candidate = current.operations
        .find((operation) => operation.externalId === externalId)
        ?.candidates.find((item) => item.id === choice)
      return candidate?.kind === 'recurringOccurrence'
        ? { externalId, occurrenceId: choice }
        : { externalId, transactionId: choice }
    })
  }
  async function confirm() {
    if (!preview.value || !canConfirm.value || busy.value) return
    observeReportOutcome('data', 'import-running')
    await perform(async () => {
      try {
        // The local queue can still hold a just-created movement the preview
        // must see; flush it before confirming so no duplicate is imported.
        await sync.flush()
        const result = await request<{ imported: number; counts: IntegrationSyncCounts }>({
          action: 'confirm',
          previewId: preview.value!.id,
          resolutions: resolutionPayload(),
        })
        notice.value = `${result.imported} movimientos importados. Los campos financieros están gobernados por Bitvavo.`
        preview.value = null
      } finally {
        await sync.refreshFromServer().catch(() => undefined)
        await refresh().catch(() => undefined)
        await useReconciliationStore()
          .load()
          .catch(() => undefined)
      }
    })
    observeReportOutcome('data', error.value ? 'import-failed' : 'import-complete')
  }
  return {
    form,
    destinations,
    configured,
    connection,
    busy,
    error,
    notice,
    preview,
    resolutions,
    canConfirm,
    load,
    connect,
    generatePreview,
    confirm,
    synchronize,
    retrySkipped,
    disconnect,
  }
}
