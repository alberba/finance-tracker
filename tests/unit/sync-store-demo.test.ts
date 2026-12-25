import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { createTestPinia } from '../helpers/pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({
  isDemoMode: vi.fn(() => true),
  resolveRuntimeNamespace: vi.fn(() => 'demo'),
}))

import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useMovementsStore } from '../../src/stores/movements'
import { useSyncStore } from '../../src/stores/sync'

const DEMO_USER_ID = 'demo'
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

describe('useSyncStore — adapter local del demo (#606)', () => {
  beforeEach(async () => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('El demo no debe contactar con el servidor.')
      }),
    )
    setActivePinia(createTestPinia())
    await wipeDemoDatabases()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await useSyncStore()
      .dispose()
      .catch(() => undefined)
    await wipeDemoDatabases().catch(() => undefined)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('arranca del bootstrap de ejemplo sin tocar la red', async () => {
    const sync = useSyncStore()
    await sync.init(DEMO_USER_ID)

    expect(sync.userId).toBe(DEMO_USER_ID)
    expect(useFinancialStateStore().accounts.map((account) => account.name)).toContain(
      'Cuenta Corriente',
    )
    expect(useFinancialStateStore().transactions.length).toBeGreaterThan(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('abre con datos y presupuesto del año en curso cuando cambia el año', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2027, 0, 2, 12) })
    await useSyncStore().init(DEMO_USER_ID)

    const { state } = useFinancialStateStore()
    expect(state.year).toBe(2027)
    expect(state.budgetCells.some((cell) => cell.year === 2027)).toBe(true)
    expect(state.transactions.some((transaction) => transaction.date === '2027-01-02')).toBe(true)
  })

  it('un comando encolado en el demo se ve tras recargar y nunca se envía', async () => {
    const sync = useSyncStore()
    await sync.init(DEMO_USER_ID)
    const category = useFinancialStateStore().state.categories.find(
      (item) => item.kind === 'expense' && item.name === 'Comida',
    )
    expect(category).toBeDefined()

    const entry = await sync.enqueueCommand({
      action: 'create',
      entityType: 'transaction',
      data: {
        id: 'demo-command-tx',
        accountId: 'cuenta-corriente',
        categoryId: category!.id,
        type: 'expense',
        date: '2026-12-01',
        description: 'Gasto encolado del demo',
        amount: 12.5,
        currency: 'EUR',
        declared: false,
        accountingMonth: null,
      },
    })
    expect(entry).not.toBeNull()
    expect((await sync.listPending()).map((pending) => pending.command)).toMatchObject([
      { action: 'create', entityType: 'transaction' },
    ])
    expect(fetch).not.toHaveBeenCalled()
    await sync.dispose()

    // Recarga: otro Pinia contra la misma IndexedDB del usuario demo.
    setActivePinia(createTestPinia())
    const reloaded = useSyncStore()
    await reloaded.init(DEMO_USER_ID)

    expect(
      useFinancialStateStore().transactions.some(
        (transaction) => transaction.description === 'Gasto encolado del demo',
      ),
    ).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('un movimiento añadido desde el store genera un comando visible tras recargar', async () => {
    const sync = useSyncStore()
    await sync.init(DEMO_USER_ID)

    const added = await useMovementsStore().addTransaction({
      date: '2026-12-01',
      month: 12,
      type: 'expense',
      accountId: 'cuenta-corriente',
      categoryId: 'Comida',
      description: 'Compra del demo desde el store',
      amount: 21.4,
    })
    expect(added).toBe(true)
    await vi.waitFor(() => expect(sync.pendingCount).toBeGreaterThan(0))
    expect((await sync.listPending()).map((pending) => pending.command)).toMatchObject([
      { action: 'create', entityType: 'transaction' },
    ])
    // Se ve al momento y tras recargar, sin tocar la red en ningún momento.
    expect(
      useFinancialStateStore().transactions.some(
        (transaction) => transaction.description === 'Compra del demo desde el store',
      ),
    ).toBe(true)
    await sync.dispose()

    setActivePinia(createTestPinia())
    await useSyncStore().init(DEMO_USER_ID)
    expect(
      useFinancialStateStore().transactions.some(
        (transaction) => transaction.description === 'Compra del demo desde el store',
      ),
    ).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('restablecer el demo vacía la cola y vuelve al bootstrap de ejemplo', async () => {
    const sync = useSyncStore()
    await sync.init(DEMO_USER_ID)
    const baselineCount = useFinancialStateStore().transactions.length

    await sync.enqueueCommand({
      action: 'create',
      entityType: 'transaction',
      data: {
        id: 'demo-reset-tx',
        accountId: 'cuenta-corriente',
        categoryId: null,
        type: 'expense',
        date: '2026-12-01',
        description: 'Gasto que se restablece',
        amount: 3,
        currency: 'EUR',
        declared: false,
        accountingMonth: null,
      },
    })
    expect(sync.pendingCount).toBeGreaterThan(0)

    await sync.resetDemo()
    expect(sync.pendingCount).toBe(0)
    expect(useFinancialStateStore().transactions).toHaveLength(baselineCount)
    expect(fetch).not.toHaveBeenCalled()
  })
})
