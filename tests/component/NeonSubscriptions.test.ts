import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'

import NeonTransactionsSection from '../../src/neon/sections/transactions/NeonTransactionsSection.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { useUiStore } from '../../src/stores/ui'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

let unmount = () => {}

afterEach(() => {
  unmount()
  vi.useRealTimers()
})

it('pulsar dos veces «Guardar» mientras se guarda crea una sola suscripción', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 20) })
  const pinia = createTestPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      accounts: [{ id: 'nomina', kind: 'cash', name: 'Nómina', openingBalance: 0 }],
      categories: [{ id: 'ocio', kind: 'expense', name: 'Ocio', sortOrder: 0 }],
    }),
  )
  useUiStore().ui.txTab = 'subscriptions'
  vi.spyOn(useSyncStore(), 'publishShown').mockReturnValue(new Promise(() => {}))
  const wrapper = mount(NeonTransactionsSection, {
    props: { isActive: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
  unmount = () => wrapper.unmount()

  await wrapper
    .findAll('button')
    .find((item) => item.text() === 'Nueva suscripción')!
    .trigger('click')
  await wrapper.get('input[name="name"]').setValue('Cine')
  await wrapper.get('input[name="amount"]').setValue('10')
  const form = wrapper.get('form#neon-subscription-form')
  await form.trigger('submit')
  await form.trigger('submit')

  expect(useFinancialStateStore().subscriptions.map(({ name }) => name)).toEqual(['Cine'])
})
