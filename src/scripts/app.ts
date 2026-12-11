import { isDemoMode } from './demo-mode'
import { setupShellNavigation } from './app/shell-navigation'
import { isReportsPath } from './app/dashboard-section-routing'
import { getAppElements } from './app/elements'
import { type UiState } from './app/ui-state'

import { DEMO_USER_ID } from '../lib/client/demo-source'
import { useFinancialStateStore } from '../stores/financial-state'
import { pinia } from '../stores/pinia'
import { useUiStore } from '../stores/ui'
import { useRecurringStore } from '../stores/recurring'
import { loadSession } from '../lib/client/session'
import { useSyncStore } from '../stores/sync'
import { registerFinanceTools, type FinanceModelContext } from '../lib/client/webmcp'

;(() => {
  'use strict'

  const financialStateStore = useFinancialStateStore(pinia)
  const uiStore = useUiStore(pinia)
  const recurringStore = useRecurringStore(pinia)
  const ui = uiStore.ui as UiState

  const el = getAppElements()

  const shellNavigation = setupShellNavigation({
    ui,
    el,
  })

  void init().catch(() => {
    financialStateStore.failLoad('No se pudo cargar tu sesión. Recarga para volver a conectar.')
  })

  async function init() {
    await hydrateState()
    ui.activeSection = shellNavigation.getSectionFromPath(window.location.pathname)
    bindEvents()
    // `/reportes` no es una sección: el shell monta la página y ningún menú
    // queda activo. El resto arranca como siempre.
    if (isReportsPath(window.location.pathname)) {
      uiStore.setPage('reports')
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

  /** Authenticated sessions and the demo hydrate through the sync store (#606). */
  async function hydrateState() {
    if (!isDemoMode()) {
      const session = await loadSession()
      if (!session.user?.id) throw new Error('La sesión no contiene una identidad válida.')
      await useSyncStore(pinia).init(session.user.id, { email: session.user.email ?? null })
    } else {
      // El demo es el segundo adapter: bootstrap de ejemplo y cola local del
      // usuario `demo`, sin servidor (#606).
      await useSyncStore(pinia).init(DEMO_USER_ID)
    }
    await recurringStore.refreshPending()
  }

  function bindEvents() {
    shellNavigation.bindNavigationEvents()
  }
})()
