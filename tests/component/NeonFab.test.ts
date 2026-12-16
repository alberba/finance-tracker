import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'

import NeonFab from '../../src/neon/layout/NeonFab.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'

// In Inversión the sheet creates the missing account (#330), and on a phone the
// FAB is the only way to reach it.
it.each([
  ['transactions', true],
  ['investment', false],
] as const)('sin cuentas, en %s el FAB bloqueado es %s', (section, blocked) => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = []
  })
  useUiStore().ui.activeSection = section
  const wrapper = mount(NeonFab, { global: { plugins: [pinia] } })

  expect(wrapper.get('button').element.disabled).toBe(blocked)
  wrapper.unmount()
})
