// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { showToast } from '../../src/scripts/toast'

beforeEach(() => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="toast"></div>'
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

it('un aviso de dos frases sigue en pantalla cuando uno corto ya se ha ido', () => {
  const toast = document.getElementById('toast')!

  showToast('Movimiento actualizado.')
  vi.advanceTimersByTime(3000)
  expect(toast.dataset.visible).toBeUndefined()

  showToast('Movimiento actualizado. Hazlo también en Stock Events.')
  vi.advanceTimersByTime(3000)
  expect(toast.dataset.visible).toBe('')
  vi.advanceTimersByTime(2000)
  expect(toast.dataset.visible).toBeUndefined()
})
