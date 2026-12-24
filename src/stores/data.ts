import { carryImportThroughReload } from '../lib/client/report-observations'
/** JSON backups use the authenticated relational export; demo remains local. */
import { Effect } from 'effect'
import { defineStore } from 'pinia'

import { buildTransactionsCsv } from '../domain/data/view-model'
import { useToast } from '../composables/useToast'
import { fetchBackup, restoreBackup } from '../lib/client/data-backup'
import { formatNumber } from '../lib/format'
import { downloadBlob } from '../lib/client/download'
import { readJson, sendRequest, type ClientHttp } from '../lib/client/http'
import { runClientHttp } from '../lib/client/runtime'
import { isDemoMode } from '../scripts/demo-mode'
import { createEmptyState, useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

interface InitializeFreshResult {
  ok: boolean
  alreadyInitialized?: boolean
  error?: string
}

/**
 * "Empezar de cero" provisions a brand-new private space for the
 * authenticated user (#605: this lived in its own one-caller module; demo
 * mode never reaches it because `startFresh` returns earlier).
 */
const initializeFreshState = (): Effect.Effect<InitializeFreshResult, never, ClientHttp> =>
  Effect.gen(function* () {
    const attempt = yield* sendRequest('/api/state/initialize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    }).pipe(
      Effect.match({
        onSuccess: (response) => ({ ok: true as const, response }),
        onFailure: (cause) => ({
          ok: false as const,
          error: cause.cause instanceof Error ? cause.cause.message : 'Error de red',
        }),
      }),
    )

    if (!attempt.ok) return attempt
    const response = attempt.response

    const body = (yield* readJson(response).pipe(Effect.orElseSucceed(() => null))) as {
      ok?: boolean
      alreadyInitialized?: boolean
      error?: string
    } | null

    if (!response.ok || !body?.ok) {
      return { ok: false, error: body?.error ?? `El servidor respondió ${response.status}` }
    }

    return { ok: true, alreadyInitialized: Boolean(body.alreadyInitialized) }
  })

export const useDataStore = defineStore('data', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  /** The JSON backup lives on the server and a restore replaces what is there. */
  const backsUpServerData = !isDemoMode()

  /** What the exported copy holds, for the toast. */
  function exportedJson(): string {
    const total = financialStateStore.state.transactions.length
    return `JSON exportado: ${formatNumber(total)} ${total === 1 ? 'movimiento' : 'movimientos'}.`
  }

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
      showToast(exportedJson())
      return true
    }
    const state = financialStateStore.state
    downloadBlob(
      JSON.stringify(state, null, 2),
      'application/json',
      `finance-tracker-${state.year}.json`,
    )
    showToast(exportedJson())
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

  /** "Empezar de cero" provisions a private space for authenticated users. */
  const canStartFresh = !isDemoMode()

  async function startFresh(): Promise<void> {
    if (!canStartFresh) {
      return
    }
    const result = await runClientHttp(initializeFreshState())
    if (!result.ok) {
      showToast(result.error ?? 'No se pudo crear el espacio nuevo.')
      return
    }
    showToast(
      result.alreadyInitialized
        ? 'Ya tienes un espacio inicializado.'
        : 'Espacio nuevo creado. Recargando…',
    )
    window.location.reload()
  }

  return {
    exportJson,
    exportTransactionsCsv,
    importJson,
    backsUpServerData,
    canStartFresh,
    startFresh,
  }
})
