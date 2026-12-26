import { carryImportThroughReload } from '../lib/client/report-observations'
/** JSON backups use the authenticated relational export; demo remains local. */
import { Effect } from 'effect'
import { defineStore } from 'pinia'
import { ref } from 'vue'

import { buildTransactionsCsv } from '../domain/data/view-model'
import { useToast } from '../composables/useToast'
import {
  backupFileProblem,
  DAMAGED_BACKUP,
  decodeBackup,
  fetchBackup,
  identityHeaders,
  restoreBackup,
  wasWiped,
} from '../lib/client/data-backup'
import { downloadBlob } from '../lib/client/download'
import { readJson, sendWithinSilence, type ClientHttp } from '../lib/client/http'
import { runClientHttp } from '../lib/client/runtime'
import { isDemoMode } from '../scripts/demo-mode'
import { todayISO } from '../scripts/utils'
import { createEmptyState, useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

const STARTED_FRESH_KEY = 'finance-started-fresh'

/**
 * Deletes everything the user has on the server, unless it changed after
 * `revision`: the backup just downloaded would not have that change.
 * `unknown`: the request was sent and nothing tells whether it deleted anything.
 */
const wipeServerData = (
  revision: number,
  userId: string | null,
): Effect.Effect<
  { ok: true } | { ok: false; stale: boolean; error: string } | { ok: false; unknown: true },
  never,
  ClientHttp
> =>
  Effect.gen(function* () {
    const headers = identityHeaders(userId)
    const response = yield* sendWithinSilence('/api/state/reset', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ revision }),
    }).pipe(Effect.orElseSucceed(() => null))
    if (response?.ok) return { ok: true }
    const body = (response &&
      (yield* readJson(response).pipe(Effect.orElseSucceed(() => null)))) as {
      error?: string
    } | null
    // A proxy answers without an error of ours, and the app may still be deleting.
    if (!response || (response.status >= 500 && !body?.error)) {
      return (yield* wasWiped(revision, headers)) ? { ok: true } : { ok: false, unknown: true }
    }
    return {
      ok: false,
      stale: response.status === 409,
      error: body?.error ?? `El servidor respondió ${response.status}`,
    }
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

  /** The JSON backup lives on the server and a restore replaces what is there. */
  const backsUpServerData = !isDemoMode()

  function downloadBackup(backup: string): void {
    downloadBlob(backup, 'application/json', `finance-tracker-${todayISO()}.json`)
  }

  /** A copy being made: it outlives the screen that asked for it. */
  const exporting = ref(false)

  /** Resolves to whether the file was produced; the toast already says why not. */
  async function exportJson(): Promise<boolean> {
    if (exporting.value) return false
    exporting.value = true
    try {
      return await produceJson()
    } finally {
      exporting.value = false
    }
  }

  async function produceJson(): Promise<boolean> {
    if (backsUpServerData) {
      const result = await runClientHttp(fetchBackup(useSyncStore().userId))
      if (!result.ok) {
        showToast(`No se pudo exportar: ${result.error}`)
        return false
      }
      downloadBackup(result.value)
      showToast('JSON exportado.')
      return true
    }
    downloadBackup(JSON.stringify(financialStateStore.state, null, 2))
    showToast('JSON exportado.')
    return true
  }

  function exportTransactionsCsv(): void {
    const state = financialStateStore.state
    downloadBlob(
      buildTransactionsCsv(state),
      'text/csv;charset=utf-8',
      `movimientos-${todayISO()}.csv`,
    )
    showToast('CSV exportado.')
  }

  /** A copy on its way, and one nobody knows about: they outlive the screen that sent it. */
  const restoring = ref(false)
  const restoreUnknown = ref(false)

  /** Why a file just chosen cannot be restored, or null; `importJson` checks it again. */
  async function fileProblem(file: File): Promise<string | null> {
    try {
      return backupFileProblem(await file.arrayBuffer(), !backsUpServerData)
    } catch {
      return 'No se pudo leer el archivo.'
    }
  }

  /** Resolves to whether the copy was restored; the toast already says why not. */
  async function importJson(file: File): Promise<boolean> {
    if (restoring.value) return false
    restoring.value = true
    restoreUnknown.value = false
    try {
      return await importFile(file)
    } finally {
      restoring.value = false
    }
  }

  async function importFile(file: File): Promise<boolean> {
    let content: string | null
    try {
      content = decodeBackup(await file.arrayBuffer())
    } catch {
      showToast('No se pudo importar el archivo.')
      return false
    }
    if (content === null) {
      showToast(`No se pudo importar: ${DAMAGED_BACKUP}`)
      return false
    }
    return backsUpServerData ? restoreJson(content) : restoreInDemo(content)
  }

  function restoreInDemo(content: string): boolean {
    try {
      const data = JSON.parse(content || '{}')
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
      return true
    } catch {
      showToast('No se pudo importar el archivo.')
      return false
    }
  }

  async function restoreJson(content: string): Promise<boolean> {
    // Commands still queued point at rows the restore is about to delete:
    // send them first, and refuse while any remain (offline).
    const syncStore = useSyncStore()
    await syncStore.flush()
    if ((await syncStore.recountPending()) > 0) {
      showToast('Envía tus cambios pendientes antes de importar.')
      return false
    }
    const result = await runClientHttp(restoreBackup(content, syncStore.userId))
    if (!result.ok) {
      if ('unknown' in result) {
        restoreUnknown.value = true
        showToast('No sabemos si la copia se restauró. Mira tus datos antes de repetirlo.')
        void syncStore.syncNow()
      } else {
        showToast(`No se pudo importar: ${result.error}`)
      }
      return false
    }
    const skipped = result.value.skipped ?? 0
    showToast(
      skipped > 0
        ? `JSON importado; ${skipped} elementos no válidos omitidos.`
        : 'JSON importado correctamente. Recargando…',
    )
    carryImportThroughReload(skipped > 0 ? 'import-skipped' : 'import-complete')
    window.location.reload()
    return true
  }

  /** The demo has no server data to delete. */
  const canStartFresh = !isDemoMode()
  const startedFresh = canStartFresh && takeStartedFresh()

  /** Sends what is waiting here; the server's backup would not have it. */
  async function sendEverything(): Promise<boolean> {
    const syncStore = useSyncStore()
    await syncStore.syncNow()
    const sent =
      syncStore.connection === 'online' &&
      syncStore.syncStatus !== 'error' &&
      syncStore.pendingCount === 0
    if (!sent) showToast('Conéctate y espera a que se envíen tus cambios.')
    return sent
  }

  /**
   * First step of «Empezar de cero»: hands the browser a full backup and returns
   * the revision it was taken at. Only the user can tell whether the file was
   * saved, so deleting is a step of its own.
   */
  async function downloadFreshBackup(): Promise<number | null> {
    if (!canStartFresh || !(await sendEverything())) return null
    const { revision, userId } = useSyncStore()
    const backup = await runClientHttp(fetchBackup(userId))
    if (!backup.ok) {
      showToast('No se pudo descargar la copia.')
      return null
    }
    downloadBackup(backup.value)
    return revision
  }

  /**
   * Second step: deletes everything, unless something changed since that backup (`stale`). After
   * an `unknown` it is safe to ask again with the same revision: the server deletes once.
   */
  async function startFresh(
    backupRevision: number,
  ): Promise<'deleted' | 'stale' | 'failed' | 'unknown'> {
    if (!canStartFresh || !(await sendEverything())) return 'failed'
    const result = await runClientHttp(wipeServerData(backupRevision, useSyncStore().userId))
    if (!result.ok) {
      if ('unknown' in result) return 'unknown'
      if (result.stale) return 'stale'
      showToast(`No se pudo empezar de cero. ${result.error}`)
      return 'failed'
    }
    // Leaves this device's copy as the server's before the page reads it again.
    await useSyncStore().syncNow()
    try {
      sessionStorage.setItem(STARTED_FRESH_KEY, '1')
    } catch {
      // Storage blocked: the page still starts empty, without the notice.
    }
    showToast('Datos borrados. Recargando…')
    window.location.reload()
    return 'deleted'
  }

  return {
    exportJson,
    exporting,
    exportTransactionsCsv,
    fileProblem,
    importJson,
    restoring,
    restoreUnknown,
    backsUpServerData,
    canStartFresh,
    startedFresh,
    downloadFreshBackup,
    startFresh,
  }
})
