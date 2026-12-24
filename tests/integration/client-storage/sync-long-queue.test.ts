import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'

import { createTestPinia } from '../../helpers/pinia'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useMovementsStore } from '../../../src/stores/movements'
import { useSyncStore } from '../../../src/stores/sync'
import { useUiStore } from '../../../src/stores/ui'

const BOOTSTRAP = {
  revision: 1,
  settings: null,
  accounts: [{ id: 'cash', name: 'Nómina', kind: 'cash', openingBalance: 0, version: 1 }],
  categories: [
    { id: 'food', name: 'Comida', kind: 'expense', sortOrder: 0, version: 1 },
    { id: 'home', name: 'Vivienda', kind: 'expense', sortOrder: 1, version: 1 },
    { id: 'fun', name: 'Ocio', kind: 'expense', sortOrder: 2, version: 1 },
  ],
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

interface Row {
  id: string
  version: number
  [field: string]: unknown
}
interface Command {
  commandId: string
  action: 'update' | 'remove'
  entityId: string
  baseVersion: number
  patch: Record<string, unknown>
}

/** The server applies edits under version control and holds each batch until the test answers it. */
describe('una cola larga de movimientos', () => {
  let rows: Map<string, Row>
  let received: Command[][]
  let release: Array<() => void>
  /** The one movement whose removal the server rejects. */
  let inUse: string | null
  let users = 0

  beforeEach(async () => {
    setActivePinia(createTestPinia())
    const ids = Array.from({ length: 15 }, (_, index) => `t${String(index + 1).padStart(2, '0')}`)
    rows = new Map(
      ids.map((id) => [
        id,
        {
          id,
          accountId: 'cash',
          categoryId: 'food',
          type: 'expense',
          date: '2026-03-10',
          description: id,
          amount: 40,
          currency: 'EUR',
          version: 1,
        },
      ]),
    )
    received = []
    release = []
    inUse = null
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/bootstrap') {
          return Response.json({ ...BOOTSTRAP, transactions: [...rows.values()] })
        }
        if (url !== '/api/sync') return Response.json({ revision: 1, changes: [] })
        const { commands } = JSON.parse(String(init?.body)) as { commands: Command[] }
        received.push(commands)
        await new Promise<void>((resolve) => release.push(resolve))
        const results = commands.map(({ commandId, action, entityId, baseVersion, patch }) => {
          const row = rows.get(entityId)!
          if (action === 'remove') {
            if (entityId === inUse) return { commandId, status: 'rejected', message: 'En uso' }
            rows.delete(entityId)
            return { commandId, status: 'applied', entityId }
          }
          if (row.version !== baseVersion) {
            return { commandId, status: 'conflict', currentVersion: row.version }
          }
          const entity = { ...row, ...patch, version: row.version + 1 }
          rows.set(entityId, entity)
          return { commandId, status: 'applied', entityId, entity }
        })
        return Response.json({ results, revision: 1, halted: false })
      }),
    )
    await useSyncStore().init(`long-queue-${(users += 1)}`)
  })

  afterEach(async () => {
    await useSyncStore().dispose()
    vi.unstubAllGlobals()
  })

  function moveTo(categoryId: string, ids: string[]): void {
    useUiStore().ui.txSelectedIds = ids
    useMovementsStore().applyBulkChanges({ type: '', accountId: '', categoryId })
  }

  const batchSent = (count: number) => vi.waitFor(() => expect(release).toHaveLength(count))
  const settled = () => vi.waitFor(() => expect(useSyncStore().pendingCount).toBe(0))
  async function answerBatch(number: number): Promise<void> {
    await batchSent(number)
    release[number - 1]!()
  }
  const shown = (id: string) => useFinancialStateStore().transactions.find((row) => row.id === id)

  it('reconstruye el estado una sola vez y acaba con todas las versiones nuevas', async () => {
    moveTo('home', [...rows.keys()])
    let rebuilt = 0
    const financial = useFinancialStateStore()
    const stopWatching = watch(
      () => financial.state,
      () => (rebuilt += 1),
      { flush: 'sync' },
    )

    for (const number of [1, 2, 3]) await answerBatch(number)
    await settled()
    stopWatching()

    expect(financial.transactions.map(({ version }) => version)).toEqual(Array(15).fill(2))
    expect(rebuilt).toBe(1)
  })

  it('editar una fila ya confirmada mientras sale el resto no choca con el propio envío', async () => {
    moveTo('home', [...rows.keys()])
    await answerBatch(1)
    await batchSent(2)

    moveTo('fun', ['t01'])
    for (const number of [2, 3, 4]) await answerBatch(number)
    await settled()

    // Un choque la mandaría otra vez, con el aviso de «se reaplicó».
    expect(received.flat().filter(({ entityId }) => entityId === 't01')).toMatchObject([
      { baseVersion: 1, patch: { categoryId: 'home' } },
      { baseVersion: 2, patch: { categoryId: 'fun' } },
    ])
    expect(rows.get('t01')).toMatchObject({ categoryId: 'fun', version: 3 })
  })

  it('lo que otro dispositivo cambió en una fila se ve en cuanto se reaplica la edición', async () => {
    moveTo('home', [...rows.keys()])
    await batchSent(1)
    rows.set('t01', { ...rows.get('t01')!, time: '21:30', version: 2 })
    // El comando manda la hora vista; aquí el servidor conserva la del otro dispositivo.
    await answerBatch(1)
    await batchSent(2)
    const retried = received[1]!.find(({ entityId }) => entityId === 't01')!
    delete retried.patch.time
    await answerBatch(2)
    await batchSent(3)

    expect(shown('t01')).toMatchObject({ categoryId: 'home', time: '21:30', version: 3 })
  })

  it('un borrado que el servidor rechaza vuelve a verse aunque queden otros por salir', async () => {
    inUse = 't01'
    useMovementsStore().deleteTransactions([...rows.keys()])
    await answerBatch(1)
    await batchSent(2)

    expect(useFinancialStateStore().transactions.map(({ id }) => id)).toEqual(['t01'])
  })
})
