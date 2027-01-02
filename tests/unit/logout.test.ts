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

import { requireAuthenticationResult } from '../../src/lib/client/authentication'
import { logOut, logoutErrorMessage } from '../../src/scripts/app/logout'
import { isDemoMode } from '../../src/scripts/demo-mode'
import { DEMO_USER_ID } from '../../src/lib/client/demo-source'
import { pinia } from '../../src/stores/pinia'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { openStorage } from '../helpers/client-storage'
import { memoryStorage } from '../helpers/memory-storage'
import { enqueueCommand } from '../helpers/sync-store'

const DEMO_DATABASES = [
  `finance-tracker-cache:${DEMO_USER_ID}`,
  `finance-tracker-outbox:${DEMO_USER_ID}`,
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
    const entry = await enqueueCommand(sync, {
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
    expect(localStorage.getItem('finance-tracker-state::demo')).toBeNull()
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

describe('cierre de sesión con los datos del dispositivo', () => {
  beforeEach(() => {
    vi.mocked(isDemoMode).mockReturnValue(false)
    vi.stubGlobal('window', { location: { href: '' } })
    vi.stubGlobal('localStorage', memoryStorage())
    // The store is the page's own, shared with the demo case above.
    useSyncStore(pinia).userId = null
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('llega a /login aunque una base local no se pueda borrar', async () => {
    const userId = 'logout-blocked'
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    ;(await openStorage(userId)).close()
    const blocker = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(`finance-tracker-cache:${userId}`)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })

    try {
      expect(await logOut({ user: { id: userId } })).toBe(true)
      expect(window.location.href).toBe('/login')
    } finally {
      blocker.close()
    }
  })

  it('con el servidor colgado lo dice sin preguntar si se descartan los cambios', async () => {
    vi.useFakeTimers()
    const confirm = vi.fn(() => true)
    vi.stubGlobal('window', { location: { href: '' }, confirm })
    vi.stubGlobal('fetch', () => new Promise(() => {}))
    useSyncStore(pinia).userId = 'logout-hung'

    const failure = logOut(null).then(() => '', logoutErrorMessage)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await failure).toBe('No se ha podido cerrar sesión: el servidor no responde.')
    expect(confirm).not.toHaveBeenCalled()
    expect(window.location.href).toBe('')
  })

  it('con un envío lento en marcha pide esperar, sin preguntar si se descartan los cambios', async () => {
    vi.useFakeTimers()
    const confirm = vi.fn(() => true)
    vi.stubGlobal('window', { location: { href: '' }, confirm })
    vi.stubGlobal('fetch', async () => new Response('{}'))
    const syncStore = useSyncStore(pinia)
    syncStore.userId = 'logout-slow'
    vi.spyOn(syncStore, 'recountPending').mockResolvedValue(3)
    vi.spyOn(syncStore, 'prepareLogout').mockReturnValue(new Promise(() => {}))

    const failure = logOut(null).then(() => '', logoutErrorMessage)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await failure).toBe('Tus cambios aún se están enviando. Inténtalo en un momento.')
    expect(confirm).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('si la sesión remota no se cierra, no sale ni borra nada', async () => {
    const userId = 'logout-not-revoked'
    ;(await openStorage(userId)).close()
    vi.mocked(requireAuthenticationResult).mockRejectedValueOnce(new Error('Sin conexión'))

    await expect(logOut({ user: { id: userId } })).rejects.toThrow('Sin conexión')

    expect(window.location.href).toBe('')
    expect((await indexedDB.databases()).map((database) => database.name)).toContain(
      `finance-tracker-cache:${userId}`,
    )
  })
})
