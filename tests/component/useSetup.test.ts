import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SETUP_LAST_STEP, useSetup, useSetupAutoOpen } from '../../src/composables/useSetup'
import { syncSettingsUpdate } from '../../src/lib/client/command-mapping'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'

vi.mock('../../src/lib/client/command-mapping', async () => {
  const { Effect } = await import('effect')
  return { syncSettingsUpdate: vi.fn(() => Effect.void) }
})

const Host = defineComponent({
  setup() {
    useSetupAutoOpen()
    return useSetup()
  },
  template: '<div />',
})

function settle(patch: Partial<ReturnType<typeof useFinancialStateStore>['state']>): void {
  useFinancialStateStore().commitState((draft) => Object.assign(draft, patch))
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.mocked(syncSettingsUpdate).mockClear()
  document.documentElement.dataset.financeReady = 'true'
  settle({
    onboardingPresented: false,
    onboardingDismissed: false,
    onboardingCompleted: false,
    onboardingStep: 0,
    tourDesktopSeen: false,
    tourMobileSeen: false,
    transactions: [],
  })
})

describe('useSetup', () => {
  const manual = { id: 'm', type: 'expense', provenance: undefined }
  const imported = { ...manual, provenance: { provider: 'bitvavo', recurring: false } }
  it.each([
    { user: 'a medias', state: {}, open: true },
    {
      user: 'a medias, con lo importado en el asistente',
      state: { transactions: [imported] },
      open: true,
    },
    { user: 'a medias, con un movimiento a mano', state: { transactions: [manual] }, open: false },
    {
      user: 'a medias, con una suscripción',
      state: { subscriptions: [{ id: 'netflix' }] },
      open: false,
    },
    {
      user: 'a medias, con el recorrido de escritorio visto',
      state: { tourDesktopSeen: true },
      open: false,
    },
    {
      user: 'a medias, con el recorrido del móvil visto',
      state: { tourMobileSeen: true },
      open: false,
    },
    { user: 'que pulsó «Ahora no»', state: { onboardingDismissed: true }, open: false },
    {
      user: 'que pulsó «Ahora no» en «Listo»',
      state: { onboardingDismissed: true, onboardingStep: SETUP_LAST_STEP },
      open: false,
    },
    { user: 'que terminó', state: { onboardingCompleted: true }, open: false },
  ])('al recargar, a alguien $user: abierto $open', async ({ state, open }) => {
    settle({ onboardingPresented: true, onboardingStep: 3, ...(state as object) })
    const wrapper = mount(Host)
    await nextTick()
    expect(useUiStore().setupOpen).toBe(open)
    expect(wrapper.vm.step).toBe(useFinancialStateStore().state.onboardingStep)
    wrapper.unmount()
  })
})
