import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({
  isDemoMode: vi.fn(() => true),
  resolveRuntimeNamespace: vi.fn(() => 'demo'),
}))

vi.mock('../../src/lib/client/authentication', () => ({
  authentication: { signOut: vi.fn(async () => ({})) },
  requireAuthenticationResult: vi.fn(async () => undefined),
}))

import { logOut } from '../../src/scripts/app/logout'
import { DEMO_USER_ID } from '../../src/lib/client/demo-source'
import { pinia } from '../../src/stores/pinia'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'

const DEMO_DATABASES = [
  `finance-tracker-cache-v2:${DEMO_USER_ID}`,
  `finance-tracker-outbox-v2:${DEMO_USER_ID}`,
]

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error(`Base bloqueada: ${name}`))
  })
}

async function wipeDemoDatabases(): Promise<void> {
  for (const name of DEMO_DATABASES) await deleteDatabase(name)
}

describe('cierre de sesión desde el demo', () => {
  beforeEach(async () => {
    vi.stubGlobal('navigator', { onLine: true })
    const win = new EventTarget() as EventTarget & {
      confirm: () => boolean
      location: { href: string }
    }
    win.confirm = () => true
    win.location = { href: '' }
    vi.stubGlobal('window', win)
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('El demo no debe contactar con el servidor.')
      }),
    )
    setActivePinia(pinia)
    await wipeDemoDatabases()
  })

  afterEach(async () => {
    await useSyncStore(pinia)
      .dispose()
      .catch(() => undefined)
    await wipeDemoDatabases().catch(() => undefined)
    vi.unstubAllGlobals()
  })

  it('conserva los cambios del demo al cerrar sesión sin usuario ni sesión', async () => {
    const sync = useSyncStore(pinia)
    await sync.init(DEMO_USER_ID)
    const entry = await sync.enqueueCommand({
      action: 'create',
      entityType: 'transaction',
      data: {
        id: 'demo-logout-tx',
        accountId: 'cuenta-corriente',
        categoryId: null,
        type: 'expense',
        date: '2026-12-01',
        description: 'Cambio del demo antes de salir',
        amount: 9.99,
        currency: 'EUR',
        declared: false,
        accountingMonth: null,
      },
    })
    expect(entry).not.toBeNull()

    await logOut(null)

    // Sin blob en localStorage: la persistencia del demo es su cola (#606).
    expect(localStorage.getItem('finance-tracker-state-v2::demo')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()

    // Al volver a entrar en el demo, el cambio sigue en su cola.
    await useSyncStore(pinia).init(DEMO_USER_ID)
    expect(
      useFinancialStateStore(pinia).transactions.some(
        (transaction) => transaction.description === 'Cambio del demo antes de salir',
      ),
    ).toBe(true)
  })
})
