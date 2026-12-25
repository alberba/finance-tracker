import { computed, watch } from 'vue'

import { isProviderGoverned } from '../domain/transactions/provenance'
import { isDemoMode } from '../scripts/demo-mode'
import { useFinancialStateStore } from '../stores/financial-state'
import { useSettingsStore, type SettingsPatch } from '../stores/settings'
import { useSyncStore } from '../stores/sync'
import { useUiStore } from '../stores/ui'
import { useFinanceReady } from './useFinanceReady'
import type { State } from '../scripts/types'

/** «Listo», the wizard's last step; 0 is «Cómo empiezas». */
export const SETUP_LAST_STEP = 6

type SetupPatch = Pick<
  SettingsPatch,
  'onboardingPresented' | 'onboardingDismissed' | 'onboardingCompleted' | 'onboardingStep'
>

/**
 * The setup wizard (#452): which step it is on, and whether it is open. The
 * step and the flags live in the user's settings, so leaving it on one device
 * resumes it on another. It never runs in the demo, which writes nothing.
 */
export function useSetup() {
  const financial = useFinancialStateStore()
  const uiStore = useUiStore()
  const ready = useFinanceReady()

  const available = computed(() => ready.value && financial.status !== 'error' && !isDemoMode())
  const step = computed(() => Math.min(financial.state.onboardingStep, SETUP_LAST_STEP))
  const completed = computed(() => financial.state.onboardingCompleted)
  const canResume = computed(() => available.value && !completed.value && !uiStore.setupOpen)

  async function save(patch: SetupPatch): Promise<void> {
    await useSettingsStore().applySettingsPatch(patch)
  }

  /** Moves to a step; resolves once the step is queued to sync. */
  function go(next: number): Promise<void> {
    return save({ onboardingStep: Math.max(0, Math.min(next, SETUP_LAST_STEP)) })
  }

  /** «Ahora no»: closes it; what was created stays, and it can be resumed. */
  function dismiss(): void {
    uiStore.setupOpen = false
    if (!completed.value && !financial.state.onboardingDismissed) {
      void save({ onboardingDismissed: true })
    }
  }

  function resume(): void {
    uiStore.setupOpen = true
  }

  /** From Preferences: someone already set up goes through it again from the start. */
  function reopen(): void {
    if (completed.value || step.value === SETUP_LAST_STEP) void go(1)
    uiStore.setupOpen = true
  }

  /** «Entendido» in «Listo». */
  function finish(): void {
    uiStore.setupOpen = false
    void save({ onboardingCompleted: true })
  }

  return { available, step, completed, canResume, go, dismiss, resume, reopen, finish }
}

/**
 * Whether the user has already got past the wizard without finishing it: the tour only starts once
 * it is closed, and only outside it are movements added by hand or anything listed here. An older version did not open it
 * again after a reload, so there are users like this, and it must not come back to them.
 */
function movedOn(state: State): boolean {
  return (
    state.tourDesktopSeen ||
    state.tourMobileSeen ||
    state.transactions.some((movement) => !isProviderGoverned(movement)) ||
    [state.subscriptions, state.goals, state.budgetCells, state.wealthSnapshots].some(
      (rows) => rows.length > 0,
    )
  )
}

/**
 * Opens the wizard on the user's first visit, and again on its step after a
 * reload half way or a restored backup. Mounted once, by the workspace.
 */
export function useSetupAutoOpen(): void {
  const financial = useFinancialStateStore()
  const uiStore = useUiStore()
  const syncStore = useSyncStore()
  const { available, completed, step } = useSetup()
  let decided = false
  watch(
    // The page may be showing this device's copy: another device can have
    // finished the setup since, so the server has the last word on opening it.
    () => available.value && !syncStore.startupPending,
    (value) => {
      if (!value || decided) return
      decided = true
      // Watchers run after this returns, so the tour sees the wizard already open.
      uiStore.setupSettled = true
      if (completed.value) return
      const { onboardingPresented, onboardingDismissed } = financial.state
      if (onboardingPresented) {
        if (onboardingDismissed) return
        if (step.value !== SETUP_LAST_STEP && movedOn(financial.state)) return
      }
      uiStore.setupOpen = true
      if (onboardingPresented) return
      void useSettingsStore().applySettingsPatch({ onboardingPresented: true })
    },
    { immediate: true },
  )
}
