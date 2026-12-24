import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('useToday', () => {
  beforeEach(() => {
    // The clock starts once per page: a fresh one, on the fake timers.
    vi.resetModules()
    vi.useFakeTimers({ now: new Date(2026, 2, 31, 23, 58) })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('pasa al día siguiente con la página abierta a medianoche y al volver a la app', async () => {
    const { useToday } = await import('../../src/composables/useToday')
    const today = useToday()
    expect(today.value.getDate()).toBe(31)

    vi.advanceTimersByTime(3 * 60_000)
    expect([today.value.getMonth() + 1, today.value.getDate()]).toEqual([4, 1])

    // In the background the phone stops the timers: only the return tells.
    vi.setSystemTime(new Date(2026, 3, 3, 9))
    window.dispatchEvent(new Event('focus'))
    expect(today.value.getDate()).toBe(3)
  })
})
