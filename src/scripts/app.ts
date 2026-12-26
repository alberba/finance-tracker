import { isDemoMode } from './demo-mode'
import { setLoad } from './app/load-retry'
import { setupShellNavigation } from './app/shell-navigation'
import { isReportsPath } from './app/dashboard-section-routing'
import { getAppElements } from './app/elements'
import { type UiState } from './app/ui-state'

import { DEMO_USER_ID } from '../lib/client/demo-source'
import { useFinancialStateStore } from '../stores/financial-state'
import { pinia } from '../stores/pinia'
import { useUiStore } from '../stores/ui'
import { useRecurringStore } from '../stores/recurring'
import { readPageIdentity } from '../lib/client/page-identity'
import { loadSession } from '../lib/client/session'
import { useSyncStore } from '../stores/sync'
import { registerFinanceTools, type FinanceModelContext } from '../lib/client/webmcp'

;(() => {
  'use strict'

  // Its files have downloaded (`src/neon/app/NeonStartupGuard.astro`).
  document.documentElement.dataset.appRunning = 'true'

  const financialStateStore = useFinancialStateStore(pinia)
  const uiStore = useUiStore(pinia)
  const recurringStore = useRecurringStore(pinia)
  const ui = uiStore.ui as UiState

  const el = getAppElements()

  const shellNavigation = setupShellNavigation({
    ui,
    el,
  })

  const LOAD_FAILED = 'No se han podido cargar tus datos.'
  let started = false
  let loading: Promise<void> | null = null

  setLoad(load)
  void load()

  /** Starts the app; once started, asks the server again for the data that never came. */
  function load(): Promise<void> {
    loading ??= (started ? reload() : init())
      .catch(() => {
        financialStateStore.failLoad(LOAD_FAILED)
        // Afterwards the sync store listens for the connection; before it, nobody does.
        if (!started) window.addEventListener('online', () => void load(), { once: true })
      })
      .finally(() => {
        loading = null
      })
    return loading
  }

  async function reload(): Promise<void> {
    const syncStore = useSyncStore(pinia)
    // Asks whether the person has signed in again since the session expired.
    if (syncStore.sessionExpired && syncStore.userId) await syncStore.init(syncStore.userId)
    else await syncStore.syncNow()
  }

  async function init() {
    await hydrateState()
    started = true
    ui.activeSection = shellNavigation.getSectionFromPath(window.location.pathname)
    bindEvents()
    // `/reportes` no es una sección: el shell monta la página y ningún menú
    // queda activo. El resto arranca como siempre.
    if (isReportsPath(window.location.pathname)) {
      shellNavigation.openReports()
    } else {
      uiStore.setPage('section')
      shellNavigation.switchSection(ui.activeSection, {
        updateHistory: false,
      })
    }
    const context = (document as Document & { modelContext?: FinanceModelContext }).modelContext
    try {
      await registerFinanceTools(context, () => {
        if (!isDemoMode() && !useSyncStore(pinia).userId) {
          throw new Error('La sesión ya no está activa.')
        }
        return financialStateStore.state
      })
    } catch {
      console.warn('No se pudieron registrar las herramientas WebMCP.')
    }
    document.documentElement.dataset.financeReady = 'true'
  }

  /**
   * Authenticated sessions and the demo hydrate through the sync store (#606).
   * Resolves as soon as there is something true to show: this device's copy of
   * the data or, on its first visit, the server's answer. The rest of the
   * startup (the server's news, the occurrences due today) goes on behind.
   * With neither, the load has failed: an empty State is not an empty account.
   */
  async function hydrateState(): Promise<void> {
    // El demo es el segundo adapter: bootstrap de ejemplo y cola local del
    // usuario `demo`, sin servidor (#606).
    const user = isDemoMode()
      ? { id: DEMO_USER_ID }
      : (readPageIdentity() ?? (await loadSession()).user)
    const id = user?.id
    if (!id) throw new Error('La sesión no contiene una identidad válida.')
    const email = user && 'email' in user ? (user.email ?? null) : null
    return new Promise((resolve, reject) => {
      let readable = isDemoMode()
      const onReadable = () => {
        readable = true
        resolve()
      }
      useSyncStore(pinia)
        .init(id, { email, onReadable })
        // Occurrences are generated over the server's rows, never over a stale
        // copy: another device may have already created or confirmed them.
        .then(() => recurringStore.refreshPending())
        .then(() => {
          if (!readable) financialStateStore.failLoad(LOAD_FAILED)
          resolve()
        }, reject)
    })
  }

  function bindEvents() {
    shellNavigation.bindNavigationEvents()
  }
})()
