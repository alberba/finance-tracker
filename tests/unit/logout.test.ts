import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({
  isDemoMode: vi.fn(() => false),
  resolveRuntimeNamespace: vi.fn(() => ''),
}))

vi.mock('../../src/lib/client/authentication', () => ({
  authentication: { signOut: vi.fn(async () => ({})) },
  requireAuthenticationResult: vi.fn(async () => undefined),
}))

import { logOut } from '../../src/scripts/app/logout'
import { isDemoMode } from '../../src/scripts/demo-mode'
import { BASE_SEED, normalizeState, persistState } from '../../src/scripts/state'

describe('cierre de sesión desde el demo', () => {
  const storage = new Map<string, string>()

  beforeEach(() => {
    storage.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.stubGlobal('window', {
      confirm: vi.fn(() => true),
      location: { href: '' },
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(isDemoMode).mockReturnValue(false)
  })

  it('conserva los cambios del demo al cerrar sesión sin usuario ni sesión', async () => {
    vi.mocked(isDemoMode).mockReturnValue(true)
    const state = normalizeState(BASE_SEED)
    state.year = 1999
    persistState(state)
    const demoBeforeLogout = localStorage.getItem('finance-tracker-state-v2::demo')
    expect(demoBeforeLogout).not.toBeNull()

    await logOut(null)

    expect(localStorage.getItem('finance-tracker-state-v2::demo')).toBe(demoBeforeLogout)
  })
})
