import 'fake-indexeddb/auto'
import { getActivePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { watch } from 'vue'

import { createTestPinia } from '../../helpers/pinia'
import { plannedAmount } from '../../../src/lib/budget-cells'
import { useBudgetStore } from '../../../src/stores/budget'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useMovementsStore } from '../../../src/stores/movements'
import { useSettingsStore } from '../../../src/stores/settings'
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
  action: 'create' | 'update' | 'remove'
  entityType: string
  entityId: string
  baseVersion: number
  patch: Record<string, unknown>
}

/** The server applies edits under version control and holds each batch until the test answers it. */
describe('una cola larga de movimientos', () => {
  let rows: Map<string, Row>
  let received: Command[][]
  let release: Array<() => void>
  /** The one row, or the entity type of the creates, that the server rejects. */
  let inUse: string | null
  let changes: Array<{ revision: number; [field: string]: unknown }>
  let networkDown: boolean
  let userId = ''
  let users = 0
  /** Every tab a case opens: one left alive retries inside whichever file runs next. */
  let clients: Array<ReturnType<typeof useSyncStore>>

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
    changes = []
    networkDown = false
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/bootstrap') {
          return Response.json({ ...BOOTSTRAP, transactions: [...rows.values()] })
        }
        if (url !== '/api/sync') {
          const since = Number(new URL(url, 'http://test').searchParams.get('since'))
          return Response.json({
            revision: 1 + changes.length,
            changes: changes.filter(({ revision }) => revision > since),
          })
        }
        if (networkDown) throw new TypeError('sin red')
        const { commands } = JSON.parse(String(init?.body)) as { commands: Command[] }
        received.push(commands)
        await new Promise<void>((resolve) => release.push(resolve))
        const results = commands.map((command) => {
          const { commandId, action, entityType, entityId, baseVersion, patch } = command
          const row = rows.get(entityId)!
          if ((entityId ?? entityType) === inUse)
            return { commandId, status: 'rejected', message: 'En uso' }
          const revision = 2 + changes.length
          const change = { revision, entityType: 'transaction', entityId }
          if (action === 'remove') {
            rows.delete(entityId)
            changes.push({ ...change, changeType: 'remove', payload: null })
            return { commandId, status: 'applied', entityId }
          }
          if (row.version !== baseVersion) {
            return { commandId, status: 'conflict', currentVersion: row.version }
          }
          const entity = { ...row, ...patch, version: row.version + 1 }
          rows.set(entityId, entity)
          changes.push({ ...change, changeType: 'update', payload: JSON.stringify(entity) })
          return { commandId, status: 'applied', entityId, entity }
        })
        return Response.json({ results, revision: 1 + changes.length, halted: false })
      }),
    )
    userId = `long-queue-${(users += 1)}`
    clients = [useSyncStore()]
    await clients[0]!.init(userId)
  })

  afterEach(async () => {
    for (const client of clients) await client.dispose()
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

  async function otherTab(): Promise<ReturnType<typeof useSyncStore>> {
    const mine = getActivePinia()!
    setActivePinia(createTestPinia())
    const other = useSyncStore()
    clients.push(other)
    await other.init(userId)
    setActivePinia(mine)
    return other
  }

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

    // Un choque la mandaría otra vez, con el aviso de que se ha combinado.
    expect(received.flat().filter(({ entityId }) => entityId === 't01')).toMatchObject([
      { baseVersion: 1, patch: { categoryId: 'home' } },
      { baseVersion: 2, patch: { categoryId: 'fun' } },
    ])
    expect(rows.get('t01')).toMatchObject({ categoryId: 'fun', version: 3 })
  })

  it('editar otra vez un movimiento con la edición anterior en vuelo no choca con ella', async () => {
    moveTo('home', ['t01'])
    await batchSent(1)
    moveTo('fun', ['t01'])
    await vi.waitFor(() => expect(useSyncStore().pendingCount).toBe(2))
    for (const number of [1, 2]) await answerBatch(number)
    await settled()

    expect(received).toMatchObject([
      [{ baseVersion: 1, patch: { categoryId: 'home' } }],
      [{ baseVersion: 2, patch: { categoryId: 'fun' } }],
    ])
    expect(shown('t01')).toMatchObject({ categoryId: 'fun', version: 3 })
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

  it('los reintentos sin red no reconstruyen el estado mientras quede cola', async () => {
    moveTo('home', [...rows.keys()].slice(0, 6))
    await batchSent(1)
    networkDown = true
    release[0]!()
    await vi.waitFor(() => expect(useSyncStore().syncStatus).toBe('error'))
    const before = useFinancialStateStore().state

    await useSyncStore().syncNow()

    expect(useSyncStore().revision).toBe(6)
    expect(useFinancialStateStore().state).toBe(before)
  })

  it('el rechazo que recibe otra pestaña deshace aquí la edición', async () => {
    const mine = useSyncStore()
    const financial = useFinancialStateStore()
    const other = await otherTab()
    inUse = 't06'
    moveTo('home', [...rows.keys()].slice(0, 6))
    await batchSent(1)
    networkDown = true
    release[0]!()
    await vi.waitFor(() => expect(mine.syncStatus).toBe('error'))
    // Las novedades propias llegan antes de que la otra pestaña envíe lo que falta.
    await mine.syncNow()
    networkDown = false
    const sent = other.syncNow()
    await answerBatch(2)
    await sent
    await mine.syncNow()

    expect(financial.transactions.find(({ id }) => id === 't06')).toMatchObject({
      categoryId: 'food',
      version: 1,
    })
  })

  it.each([
    {
      change: 'un movimiento suelto',
      id: 't06',
      edit: () => moveTo('home', ['t06']),
      value: () => shown('t06')!.categoryId,
      before: 'food',
      edited: 'home',
    },
    {
      change: 'el nombre de una categoría',
      id: 'food',
      edit: () => useSettingsStore().renameCategory('food', 'Súper'),
      value: () => useFinancialStateStore().state.categories.find(({ id }) => id === 'food')!.name,
      before: 'Comida',
      edited: 'Súper',
    },
    {
      change: 'un plan de presupuesto nuevo',
      id: 'budgetEntry',
      edit: () => useBudgetStore().saveBudgetPlans([{ categoryId: 'food', plan: [100] }], 2026),
      value: () => plannedAmount(useFinancialStateStore().budgetCells, 'food', 2026, 1),
      before: 0,
      edited: 100,
    },
  ])(
    'el rechazo que recibe otra pestaña deshace aquí $change',
    async ({ id, edit, value, before, edited }) => {
      const mine = useSyncStore()
      const other = await otherTab()
      inUse = id
      networkDown = true
      edit()
      await vi.waitFor(() => expect(mine.syncStatus).toBe('error'))
      expect(value()).toBe(edited)

      networkDown = false
      const sent = other.syncNow()
      await answerBatch(1)
      await sent
      await mine.syncNow()

      expect(value()).toBe(before)
    },
  )

  it('lo que envía otra pestaña deja de contar aquí como pendiente', async () => {
    const mine = useSyncStore()
    const other = await otherTab()
    networkDown = true
    moveTo('home', ['t06'])
    await vi.waitFor(() => expect(mine.syncStatus).toBe('error'))
    expect(mine.pendingCount).toBe(1)

    networkDown = false
    const sent = other.syncNow()
    await answerBatch(1)
    await sent
    await mine.syncNow()

    expect(mine).toMatchObject({ pendingCount: 0, syncStatus: 'idle' })
  })

  it('el rechazo que recibe otra pestaña deshace lo que esta página abrió ya en cola', async () => {
    inUse = 't06'
    networkDown = true
    moveTo('home', ['t06'])
    await vi.waitFor(() => expect(useSyncStore().syncStatus).toBe('error'))
    await useSyncStore().dispose()
    setActivePinia(createTestPinia())
    clients.push(useSyncStore())
    await useSyncStore().init(userId)
    expect(shown('t06')).toMatchObject({ categoryId: 'home' })

    networkDown = false
    const opened = otherTab()
    await answerBatch(1)
    await opened
    await useSyncStore().syncNow()

    expect(shown('t06')).toMatchObject({ categoryId: 'food' })
  })
})
