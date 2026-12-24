import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NeonWealthSection from '../../src/neon/sections/wealth/NeonWealthSection.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

let unmount = () => {}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 31, 22) })
})

afterEach(() => {
  unmount()
  vi.useRealTimers()
})

it('al volver a la app otro mes, Patrimonio ofrece cerrar el mes nuevo', async () => {
  const pinia = createTestPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      accounts: [{ id: 'cuenta', kind: 'cash', name: 'Cuenta', openingBalance: 100 }],
    }),
  )
  const wrapper = mount(NeonWealthSection, {
    props: { isActive: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
  unmount = () => wrapper.unmount()
  expect(wrapper.text()).toContain('Marzo sin cerrar')

  vi.setSystemTime(new Date(2026, 3, 1, 9))
  window.dispatchEvent(new Event('focus'))
  await nextTick()

  expect(wrapper.text()).toContain('Abril sin cerrar')
})
