import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { PROVIDERS } from '../../src/neon/providers'
import NeonConnectionsBlock from '../../src/neon/sections/settings/NeonConnectionsBlock.vue'

describe('Conexiones renderizadas desde el registro de proveedores (#664)', () => {
  const mounted: Array<{ unmount(): void }> = []

  beforeEach(() => {
    setActivePinia(createPinia())
  })
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) wrapper.unmount()
    // happy-dom has no `animate`, and the other files share this document.
    Reflect.deleteProperty(Element.prototype, 'animate')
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

  it('mantiene el panel montado hasta que termina su salida y devuelve el foco', async () => {
    // The first import of a panel can outlast `waitFor` on a busy machine.
    await PROVIDERS.find((entry) => entry.info.id === 'stockevents')!.loadPanel()
    let finish = () => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))
    Element.prototype.animate = () => ({ finished, cancel: () => {} }) as unknown as Animation
    const wrapper = mount(NeonConnectionsBlock, {
      attachTo: document.body,
      global: { plugins: [createPinia()] },
    })
    mounted.push(wrapper)
    const launcher = wrapper.get('[data-provider-open="stockevents"]')
    ;(launcher.element as HTMLElement).focus()
    await launcher.trigger('click')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('dialog').exists()).toBe(true))
    expect(wrapper.find('dialog').element).toHaveProperty('open', true)

    await wrapper.get('dialog button[aria-label="Cerrar"]').trigger('click')
    await flushPromises()
    // The panel slides out before it unmounts.
    expect(wrapper.find('dialog').exists()).toBe(true)

    finish()
    await vi.waitFor(() => expect(wrapper.find('dialog').exists()).toBe(false))
    await nextTick()
    expect(document.activeElement).toBe(launcher.element)
  })
})
