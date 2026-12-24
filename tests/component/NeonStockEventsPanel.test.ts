import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { nextTick } from 'vue'

import NeonStockEventsPanel from '../../src/neon/sections/settings/NeonStockEventsPanel.vue'
import { useStockEventsStore } from '../../src/stores/stockevents'

let unmount = () => {}

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => unmount())

it('offers its options only once there is a key for them to have any effect', async () => {
  const wrapper = mount(NeonStockEventsPanel, { attachTo: document.body, props: { open: true } })
  unmount = () => wrapper.unmount()

  expect(wrapper.findAll('[role="switch"]')).toHaveLength(0)

  useStockEventsStore().credentialConfigured = true
  await nextTick()

  expect(wrapper.findAll('[role="switch"]')).toHaveLength(2)
})
