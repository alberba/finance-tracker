import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import NeonHoldButton from '../../src/neon/ui/NeonHoldButton.vue'

const HOLD_MS = 1800

describe('NeonHoldButton', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  const mountButton = () => mount(NeonHoldButton, { slots: { default: 'Mantén pulsado' } })

  it.each([
    { how: 'el puntero', down: 'pointerdown', up: 'pointerup', options: { button: 0 } },
    { how: 'el teclado', down: 'keydown', up: 'keyup', options: { key: 'Enter' } },
  ])('con $how actúa solo si se mantiene', async ({ down, up, options }) => {
    const wrapper = mountButton()

    await wrapper.trigger(down, options)
    vi.advanceTimersByTime(HOLD_MS - 1)
    await wrapper.trigger(up, options)
    vi.advanceTimersByTime(HOLD_MS)
    expect(wrapper.emitted('confirm')).toBeUndefined()

    await wrapper.trigger(down, options)
    vi.advanceTimersByTime(HOLD_MS)
    expect(wrapper.emitted('confirm')).toHaveLength(1)
  })

  it('la repetición de la tecla no vuelve a empezar la cuenta', async () => {
    const wrapper = mountButton()

    await wrapper.trigger('keydown', { key: ' ' })
    vi.advanceTimersByTime(HOLD_MS / 2)
    await wrapper.trigger('keydown', { key: ' ', repeat: true })
    vi.advanceTimersByTime(HOLD_MS / 2)

    expect(wrapper.emitted('confirm')).toHaveLength(1)
  })

  it('un lector de pantalla, que no puede mantener, lo activa con un clic; un clic normal no', async () => {
    const wrapper = mountButton()

    await wrapper.trigger('click', { detail: 1 })
    expect(wrapper.emitted('confirm')).toBeUndefined()
    await wrapper.trigger('click', { detail: 0 })
    expect(wrapper.emitted('confirm')).toHaveLength(1)
  })
})
