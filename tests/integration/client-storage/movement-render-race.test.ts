import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listAll, openStorage } from '../../helpers/client-storage'
import { createTestPinia } from '../../helpers/pinia'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useInvestmentStore } from '../../../src/stores/investment'
import { useMovementsStore } from '../../../src/stores/movements'
import { useSettingsStore } from '../../../src/stores/settings'
import { useSyncStore } from '../../../src/stores/sync'
import { useUiStore } from '../../../src/stores/ui'

const BOOTSTRAP = {
  revision: 1,
  settings: null,
  accounts: [
    { id: 'cash', name: 'Nómina', kind: 'cash', openingBalance: 0, version: 1 },
    { id: 'broker', name: 'Bróker', kind: 'investment', openingBalance: 0, version: 1 },
  ],
  categories: [
    { id: 'funds', name: 'Fondos', kind: 'investment', sortOrder: 0, version: 1 },
    { id: 'food', name: 'Comida', kind: 'expense', sortOrder: 0, version: 1 },
  ],
  transactions: [],
  subscriptions: [],
  recurringRules: [],
  pendingMovements: [],
  budgetEntries: [],
  goals: [],
  contributions: [],
  userInstruments: [],
  wealthSnapshots: [],
  stockeventsSymbolMappings: [],
  stockeventsCashSyncEntries: [],
  integrationConnections: [],
  providerOperations: [],
  movementLinks: [],
}

/**
 * A repaint (the answer to an earlier command, another device's change) installs the server's
 * model plus the queue. It starts here right before the movement is accepted, so it always ends
 * while the movement still waits for what it references and is in neither of the two.
 */
describe('un movimiento recién apuntado sobrevive a un repintado', () => {
  let userId = ''
  let users = 0

  beforeEach(async () => {
    setActivePinia(createTestPinia())
    userId = `render-race-${(users += 1)}`
    // Nothing reaches the server: what counts is what the durable queue holds.
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/bootstrap') return Response.json(BOOTSTRAP)
        if (url.startsWith('/api/changes')) return Response.json({ revision: 1, changes: [] })
        throw new TypeError('sin red')
      }),
    )
    await useSyncStore().init(userId)
  })

  afterEach(async () => {
    await useSyncStore().dispose()
    vi.unstubAllGlobals()
  })

  const repaint = () => {
    const sync = useSyncStore()
    return sync.runEffect(sync.renderReadModelEffect())
  }

  async function queuedCreates(entityType: string) {
    const storage = await openStorage(userId)
    try {
      return (await listAll(storage)).flatMap(({ command }) =>
        command.action === 'create' && command.entityType === entityType ? [command.data] : [],
      )
    } finally {
      storage.close()
    }
  }

  function buyVwce(): void {
    const accepted = useInvestmentStore().addMovement({
      date: '2026-03-10',
      month: 3,
      side: 'buy',
      time: '10:00',
      symbol: 'VWCE',
      categoryId: 'funds',
      unitPrice: '100',
      units: '2',
      fee: '0',
      currency: 'EUR',
      exchangeRate: '',
      declared: false,
      accountId: 'cash',
      destinationAccountId: 'broker',
    })
    expect(accepted).toBe(true)
  }

  it('la compra de un símbolo nuevo llega a la cola y no deja de verse', async () => {
    const repainted = repaint()
    buyVwce()
    await repainted

    expect(useFinancialStateStore().transactions).toMatchObject([{ symbol: 'VWCE', units: 2 }])
    await vi.waitFor(async () => {
      expect(await queuedCreates('userInstrument')).toHaveLength(1)
      expect(await queuedCreates('transaction')).toMatchObject([{ operation: { units: 2 } }])
    })
  })

  it('el gasto en una cuenta recién creada llega a la cola', async () => {
    useSettingsStore().addEntity('cash', 'Ahorro', '0')
    const account = useFinancialStateStore().cashAccounts.find(({ name }) => name === 'Ahorro')!
    const repainted = repaint()
    useMovementsStore().addTransaction({
      date: '2026-03-10',
      month: 3,
      type: 'expense',
      accountId: account.id,
      categoryId: 'food',
      description: 'Cena',
      amount: 40,
    })
    await repainted

    await vi.waitFor(async () =>
      expect(await queuedCreates('transaction')).toMatchObject([
        { accountId: account.id, description: 'Cena' },
      ]),
    )
  })

  it('la edición en bloque hacia una cuenta recién creada guarda la cuenta en todas las filas', async () => {
    const stored = ['t1', 't2', 't3'].map((id) => ({
      id,
      accountId: 'cash',
      categoryId: 'food',
      type: 'expense',
      date: '2026-03-10',
      description: id,
      amount: 40,
      currency: 'EUR',
      version: 1,
    }))
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (url === '/api/bootstrap') return Response.json({ ...BOOTSTRAP, transactions: stored })
      throw new TypeError('sin red')
    })
    userId = `${userId}-stored`
    await useSyncStore().init(userId)
    useSettingsStore().addEntity('cash', 'Ahorro', '0')
    const account = useFinancialStateStore().cashAccounts.find(({ name }) => name === 'Ahorro')!
    useUiStore().ui.txSelectedIds = ['t1', 't2', 't3']

    const repainted = repaint()
    useMovementsStore().applyBulkChanges({ type: '', accountId: account.id, categoryId: '' })
    await repainted

    const toNewAccount = Array(3).fill(expect.objectContaining({ accountId: account.id }))
    expect(useFinancialStateStore().transactions).toEqual(toNewAccount)
    await vi.waitFor(async () => {
      const storage = await openStorage(userId)
      const queued = await listAll(storage).finally(() => storage.close())
      const patches = queued.flatMap(({ command }) =>
        command.action === 'update' && command.entityType === 'transaction' ? [command.patch] : [],
      )
      expect(patches).toEqual(toNewAccount)
    })
  })

  it('una compra borrada antes de llegar a la cola no vuelve con el repintado', async () => {
    const repainted = repaint()
    buyVwce()
    const [bought] = useFinancialStateStore().transactions
    useMovementsStore().deleteTransaction(bought!.id)
    await repainted

    expect(useFinancialStateStore().transactions).toEqual([])
    await vi.waitFor(async () => expect(await queuedCreates('userInstrument')).toHaveLength(1))
    await repaint()
    expect(await queuedCreates('transaction')).toEqual([])
  })
})
