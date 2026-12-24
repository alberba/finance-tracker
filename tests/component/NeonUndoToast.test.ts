import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NeonUndoToast from '../../src/neon/ui/NeonUndoToast.vue'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it.each([
  { held: 'el foco', on: 'focusin', off: 'focusout' },
  { held: 'el puntero', on: 'pointerenter', off: 'pointerleave' },
])('no se va mientras tiene $held, y al soltarlo da otros 10 s', async ({ on, off }) => {
  const wrapper = mount(NeonUndoToast, { props: { open: false, message: 'Eliminado' } })
  const closed = () => wrapper.emitted('update:open') !== undefined
  await wrapper.setProps({ open: true })
  await nextTick()
  const toast = wrapper.get('[data-undo-toast]')

  vi.advanceTimersByTime(9_000)
  await toast.trigger(on)
  vi.advanceTimersByTime(60_000)
  expect(closed()).toBe(false)

  await toast.trigger(off)
  vi.advanceTimersByTime(9_000)
  expect(closed()).toBe(false)
  vi.advanceTimersByTime(1_000)
  expect(closed()).toBe(true)
  wrapper.unmount()
})
