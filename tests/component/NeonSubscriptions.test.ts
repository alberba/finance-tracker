import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'

import NeonTransactionsSection from '../../src/neon/sections/transactions/NeonTransactionsSection.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { useUiStore } from '../../src/stores/ui'
import type { Subscription } from '../../src/scripts/types'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

let unmount = () => {}

afterEach(() => {
  unmount()
  vi.useRealTimers()
})

const CINE: Subscription = {
  id: 'cine',
  name: 'Cine',
  amount: 10,
  accountId: 'nomina',
  categoryId: 'ocio',
  frequency: 'monthly',
  startDate: '2026-01-15',
  nextChargeDate: '2026-04-15',
  active: true,
}

/** Mounts the tab with writes that never land. */
function mountSaving(subscriptions: Subscription[] = []) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 20) })
  const pinia = createTestPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      accounts: [{ id: 'nomina', kind: 'cash', name: 'Nómina', openingBalance: 0 }],
      categories: [{ id: 'ocio', kind: 'expense', name: 'Ocio', sortOrder: 0 }],
      subscriptions,
    }),
  )
  useUiStore().ui.txTab = 'subscriptions'
  const published = vi.spyOn(useSyncStore(), 'publishShown').mockReturnValue(new Promise(() => {}))
  const wrapper = mount(NeonTransactionsSection, {
    props: { isActive: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
  unmount = () => wrapper.unmount()
  const press = (name: string) =>
    wrapper
      .findAll('button')
      .find((item) => item.text().startsWith(name))!
      .trigger('click')
  return { wrapper, press, published }
}

it('pulsar dos veces «Guardar» mientras se guarda crea una sola suscripción', async () => {
  const { wrapper, press } = mountSaving()

  await press('Nueva suscripción')
  await wrapper.get('input[name="name"]').setValue('Cine')
  await wrapper.get('input[name="amount"]').setValue('10')
  const form = wrapper.get('form#neon-subscription-form')
  await form.trigger('submit')
  await form.trigger('submit')

  expect(useFinancialStateStore().subscriptions.map(({ name }) => name)).toEqual(['Cine'])
})

it('pulsar dos veces «Guardar» al editar guarda una vez', async () => {
  const { wrapper, press, published } = mountSaving([CINE])

  await press('Cine')
  await press('Editar')
  await wrapper.get('input[name="amount"]').setValue('12')
  const form = wrapper.get('form#neon-subscription-form')
  await form.trigger('submit')
  await form.trigger('submit')

  expect(published).toHaveBeenCalledOnce()
})

it('pulsar dos veces «Pausar» mientras se guarda la pausa una vez', async () => {
  const { press, published } = mountSaving([CINE])

  await press('Cine')
  await press('Pausar')
  await press('Pausar')

  expect(published).toHaveBeenCalledOnce()
})
