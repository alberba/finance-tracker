import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it, vi } from 'vitest'

import SetupPreferences from '../../src/neon/onboarding/steps/SetupPreferences.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'

vi.mock('../../src/lib/client/command-mapping', async () => {
  const { Effect } = await import('effect')
  return { syncSettingsUpdate: vi.fn(() => Effect.void) }
})

beforeEach(() => setActivePinia(createPinia()))

function mountStep(openingBalance: number) {
  useUiStore().setupOpen = true
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [{ id: 'a', name: 'Banco', kind: 'cash', openingBalance }] as never
  })
  const wrapper = mount(SetupPreferences, { attachTo: document.body })
  const button = (text: string) =>
    wrapper.findAll('button').find((item) => item.text().endsWith(text))!
  const chosen = () => wrapper.get('[aria-label="Moneda"] [aria-pressed="true"]').text()
  return { wrapper, button, chosen }
}

it('en la puesta en marcha con importes, cancelar deja elegida la moneda que había', async () => {
  const { wrapper, button, chosen } = mountStep(100)

  await button('Otra').trigger('click')
  await wrapper.get('input').setValue('sek')
  await flushPromises()
  expect(wrapper.get('dialog').element.open).toBe(true)
  await button('Cancelar').trigger('click')
  await flushPromises()

  expect(useFinancialStateStore().currency).toBe('EUR')
  expect(chosen()).toContain('EUR')
  wrapper.unmount()
})

it('en la puesta en marcha con importes, cambia la moneda al confirmarlo', async () => {
  const { wrapper, button, chosen } = mountStep(100)

  await button('USD').trigger('click')
  await flushPromises()
  expect(useFinancialStateStore().currency).toBe('EUR')
  await button('Cambiar moneda').trigger('click')
  await flushPromises()

  expect(useFinancialStateStore().currency).toBe('USD')
  expect(chosen()).toContain('USD')
  wrapper.unmount()
})

it('en la puesta en marcha sin importes, cambia la moneda sin preguntar', async () => {
  const { wrapper, button } = mountStep(0)

  await button('USD').trigger('click')
  await flushPromises()

  expect(wrapper.get('dialog').element.open).toBe(false)
  expect(useFinancialStateStore().currency).toBe('USD')
  wrapper.unmount()
})
