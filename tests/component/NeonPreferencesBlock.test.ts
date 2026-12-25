import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it, vi } from 'vitest'

import NeonPreferencesBlock from '../../src/neon/sections/settings/NeonPreferencesBlock.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'

vi.mock('../../src/lib/client/command-mapping', async () => {
  const { Effect } = await import('effect')
  return { syncSettingsUpdate: vi.fn(() => Effect.void) }
})

it('sin importes, guarda la moneda que el campo envía al salir de la pantalla', async () => {
  setActivePinia(createPinia())
  const wrapper = mount(NeonPreferencesBlock, { attachTo: document.body })
  const field = wrapper.get<HTMLInputElement>('#settings-currency').element
  field.value = 'usd'
  field.dispatchEvent(new Event('input'))

  // Chromium sends the `change` of a focused field while it leaves the page.
  wrapper.unmount()
  field.dispatchEvent(new Event('change'))
  await flushPromises()

  expect(useFinancialStateStore().currency).toBe('USD')
})
