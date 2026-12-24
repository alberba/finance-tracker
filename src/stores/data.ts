import { carryImportThroughReload } from '../lib/client/report-observations'
/** JSON backups use the authenticated relational export; demo remains local. */
import { Effect } from 'effect'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { buildDataSummaryViewModel, buildTransactionsCsv } from '../domain/data/view-model'
import { useToast } from '../composables/useToast'
import { fetchBackup, restoreBackup } from '../lib/client/data-backup'
import { downloadBlob } from '../lib/client/download'
import { readJson, sendRequest, type ClientHttp } from '../lib/client/http'
import { runClientHttp } from '../lib/client/runtime'
import { isDemoMode } from '../scripts/demo-mode'
import { createEmptyState, useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

const STARTED_FRESH_KEY = 'finance-started-fresh'

/**
 * Deletes everything the user has on the server, unless it changed after
 * `revision`: the backup just downloaded would not have that change.
 */
const wipeServerData = (
  revision: number,
): Effect.Effect<{ ok: true } | { ok: false; error: string }, never, ClientHttp> =>
  Effect.gen(function* () {
    const response = yield* sendRequest('/api/state/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision }),
    }).pipe(Effect.orElseSucceed(() => null))
    if (!response) return { ok: false, error: 'Se perdió la conexión.' }
    if (response.ok) return { ok: true }
    const body = (yield* readJson(response).pipe(Effect.orElseSucceed(() => null))) as {
      error?: string
    } | null
    return { ok: false, error: body?.error ?? `El servidor respondió ${response.status}` }
  })

/** Whether this page is the one that loads after «Empezar de cero»; it answers once. */
function takeStartedFresh(): boolean {
  try {
    const started = sessionStorage.getItem(STARTED_FRESH_KEY) !== null
    sessionStorage.removeItem(STARTED_FRESH_KEY)
    return started
  } catch {
    return false
  }
}

export const useDataStore = defineStore('data', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const summary = computed(() => buildDataSummaryViewModel(financialStateStore.state))

  /** The JSON backup lives on the server and a restore replaces what is there. */
  const backsUpServerData = !isDemoMode()

  /** Resolves to whether the file was produced; the toast already says why not. */
  async function exportJson(): Promise<boolean> {
    if (backsUpServerData) {
      const result = await runClientHttp(fetchBackup())
      if (!result.ok) {
        showToast(`No se pudo exportar: ${result.error}`)
        return false
      }
      const day = new Date().toISOString().slice(0, 10)
      downloadBlob(result.value, 'application/json', `finance-tracker-${day}.json`)
      showToast('JSON exportado.')
      return true
    }
    const state = financialStateStore.state
    downloadBlob(
      JSON.stringify(state, null, 2),
      'application/json',
      `finance-tracker-${state.year}.json`,
    )
    showToast('JSON exportado.')
    return true
  }

  function exportTransactionsCsv(): void {
    const state = financialStateStore.state
    downloadBlob(
      buildTransactionsCsv(state),
      'text/csv;charset=utf-8',
      `movimientos-${state.year}.csv`,
    )
    showToast('CSV exportado.')
  }

  /** Resolves to whether the copy was restored; the toast already says why not. */
  async function importJson(file: File): Promise<boolean> {
    if (backsUpServerData) {
      return restoreJson(file)
    }
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => {
        try {
          const data = JSON.parse(String(reader.result || '{}'))
          const {
            onboardingPresented,
            onboardingDismissed,
            onboardingCompleted,
            onboardingStep,
            tourDesktopSeen,
            tourMobileSeen,
          } = financialStateStore.state
          financialStateStore.replaceState({
            // A demo export is a whole State; the empty state only fills
            // fields a file from before the server model may not carry.
            ...createEmptyState(),
            ...data,
            onboardingPresented,
            onboardingDismissed,
            onboardingCompleted,
            onboardingStep,
            tourDesktopSeen,
            tourMobileSeen,
          })
          showToast('JSON importado correctamente.')
          resolve(true)
        } catch {
          showToast('No se pudo importar el archivo.')
          resolve(false)
        }
      }
      reader.onerror = () => {
        showToast('No se pudo importar el archivo.')
        resolve(false)
      }
      reader.readAsText(file, 'utf-8')
    })
  }

  async function restoreJson(file: File): Promise<boolean> {
    // Commands still queued point at rows the restore is about to delete:
    // send them first, and refuse while any remain (offline).
    const syncStore = useSyncStore()
    await syncStore.flush()
    if (syncStore.pendingCount > 0) {
      showToast('Hay cambios sin sincronizar. Conéctate y vuelve a intentarlo.')
      return false
    }
    const result = await runClientHttp(restoreBackup(await file.text()))
    if (!result.ok) {
      showToast(`No se pudo importar: ${result.error}`)
      return false
    }
    showToast(
      result.value.skipped > 0
        ? `JSON importado; ${result.value.skipped} elementos sin cuenta o categoría, o con datos no válidos, se omitieron. Recargando…`
        : 'JSON importado correctamente. Recargando…',
    )
    carryImportThroughReload(result.value.skipped > 0 ? 'import-skipped' : 'import-complete')
    window.location.reload()
    return true
  }

  /** The demo has no server data to delete. */
  const canStartFresh = !isDemoMode()
  const startedFresh = canStartFresh && takeStartedFresh()

  /** «Empezar de cero»: downloads a full backup and only then deletes everything. */
  async function startFresh(): Promise<void> {
    if (!canStartFresh) return
    // The backup comes from the server: what is still waiting here would be lost.
    const syncStore = useSyncStore()
    await syncStore.syncNow()
    if (
      syncStore.connection === 'offline' ||
      syncStore.syncStatus === 'error' ||
      syncStore.pendingCount > 0
    ) {
      showToast('No se ha borrado nada: conéctate y espera a que se envíen tus cambios.')
      return
    }
    const { revision } = syncStore
    const downloaded = await exportJson().catch(() => false)
    if (!downloaded) {
      showToast('No se pudo descargar la copia. No se ha borrado nada.')
      return
    }
    const result = await runClientHttp(wipeServerData(revision))
    if (!result.ok) {
      showToast(`No se pudo empezar de cero. ${result.error}`)
      return
    }
    // Leaves this device's copy as the server's before the page reads it again.
    await syncStore.syncNow()
    try {
      sessionStorage.setItem(STARTED_FRESH_KEY, '1')
    } catch {
      // Storage blocked: the page still starts empty, without the notice.
    }
    showToast('Copia descargada y datos borrados. Recargando…')
    window.location.reload()
  }

  return {
    summary,
    exportJson,
    exportTransactionsCsv,
    importJson,
    backsUpServerData,
    canStartFresh,
    startedFresh,
    startFresh,
  }
})
