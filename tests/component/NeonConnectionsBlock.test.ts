import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PROVIDERS } from '../../src/neon/providers'
import NeonConnectionsBlock from '../../src/neon/sections/settings/NeonConnectionsBlock.vue'

describe('Conexiones renderizadas desde el registro de proveedores (#664)', () => {
  const mounted: Array<{ unmount(): void }> = []

  beforeEach(() => {
    setActivePinia(createPinia())
  })
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
  })

  it('paints one card per registered provider with its registry metadata', () => {
    const wrapper = mount(NeonConnectionsBlock, {
      global: { plugins: [createPinia()] },
    })
    mounted.push(wrapper)
    const cards = wrapper.findAll('[data-provider-card]')
    expect(cards).toHaveLength(PROVIDERS.length)
    for (const entry of PROVIDERS) {
      const card = wrapper.get(`[data-provider-card="${entry.info.id}"]`)
      expect(card.text()).toContain(entry.info.name)
      expect(card.text()).toContain(entry.info.initials)
      expect(card.text()).toContain(entry.info.description)
      const button = wrapper.get(`[data-provider-open="${entry.info.id}"]`)
      expect(button.text()).toContain(entry.info.action)
      expect(button.attributes('aria-label')).toBe(entry.info.name)
    }
  })
})
