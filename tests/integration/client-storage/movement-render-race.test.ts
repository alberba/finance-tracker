import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listAll, openStorage } from '../../helpers/client-storage'
import { createTestPinia } from '../../helpers/pinia'
import { todayISO } from '../../../src/scripts/utils'
import { useBudgetStore } from '../../../src/stores/budget'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useGoalsStore } from '../../../src/stores/goals'
import { useInvestmentStore } from '../../../src/stores/investment'
import { useMarketStore } from '../../../src/stores/market'
import { useMovementsStore } from '../../../src/stores/movements'
import { useRecurringStore } from '../../../src/stores/recurring'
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
    { id: 'trips', name: 'Viajes', kind: 'saving', sortOrder: 0, version: 1 },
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

const STORED_MOVEMENT = {
  accountId: 'cash',
  categoryId: 'food',
  type: 'expense',
  date: '2026-03-10',
  amount: 40,
  currency: 'EUR',
  version: 1,
}

/**
 * A repaint (the answer to an earlier command, another device's change) installs the server's
 * model plus the queue. It starts here right before the change is accepted, so it always ends
 * while the change still waits for what it references and is in neither of the two.
 */
describe('lo recién guardado sobrevive a un repintado', () => {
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

  async function queued() {
    const storage = await openStorage(userId)
    const entries = await listAll(storage).finally(() => storage.close())
    return entries.map(({ command }) => command)
  }

  const queuedCreates = async (entityType: string) =>
    (await queued()).flatMap((command) =>
      command.action === 'create' && command.entityType === entityType ? [command.data] : [],
    )

  const queuedUpdates = async (entityType: string) =>
    (await queued()).flatMap((command) =>
      command.action === 'update' && command.entityType === entityType ? [command.patch] : [],
    )

  /** Opens another user whose server already holds these rows. */
  async function startWith(rows: Partial<Record<keyof typeof BOOTSTRAP, unknown[]>>) {
    vi.mocked(fetch).mockImplementation(async (url) => {
      if (url === '/api/bootstrap') return Response.json({ ...BOOTSTRAP, ...rows })
      throw new TypeError('sin red')
    })
    userId = `${userId}-stored`
    await useSyncStore().init(userId)
  }

  function addCashAccount(): string {
    useSettingsStore().addEntity('cash', 'Ahorro', '0')
    return useFinancialStateStore().cashAccounts.find(({ name }) => name === 'Ahorro')!.id
  }

  function recordToasts(): string[] {
    const messages: string[] = []
    const toast = {
      dataset: {},
      hasAttribute: () => false,
      set textContent(message: string) {
        messages.push(message)
      },
    }
    vi.stubGlobal('document', {
      getElementById: () => toast,
      addEventListener: () => {},
      removeEventListener: () => {},
    })
    return messages
  }

  function buyVwce(): Promise<boolean> {
    return useInvestmentStore().addMovement({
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

  it('el instrumento que se crea al guardar otro cambio no deja de verse', async () => {
    const repainted = repaint()
    const ensured = useMarketStore().ensureInstrument({ symbol: 'VWCE', currency: 'EUR' })
    await repainted

    expect(useFinancialStateStore().instruments).toMatchObject([{ symbol: 'VWCE' }])
    await ensured
    expect(await queuedCreates('userInstrument')).toHaveLength(1)
  })

  it('el gasto en una cuenta recién creada llega a la cola', async () => {
    const accountId = addCashAccount()
    const repainted = repaint()
    useMovementsStore().addTransaction({
      date: '2026-03-10',
      month: 3,
      type: 'expense',
      accountId,
      categoryId: 'food',
      description: 'Cena',
      amount: 40,
    })
    await repainted

    await vi.waitFor(async () =>
      expect(await queuedCreates('transaction')).toMatchObject([
        { accountId, description: 'Cena' },
      ]),
    )
  })

  it('la edición en bloque hacia una cuenta recién creada guarda la cuenta en todas las filas', async () => {
    await startWith({
      transactions: ['t1', 't2', 't3'].map((id) => ({ ...STORED_MOVEMENT, id, description: id })),
    })
    const accountId = addCashAccount()
    useUiStore().ui.txSelectedIds = ['t1', 't2', 't3']

    const repainted = repaint()
    useMovementsStore().applyBulkChanges({ type: '', accountId, categoryId: '' })
    await repainted

    const toNewAccount = Array(3).fill(expect.objectContaining({ accountId }))
    expect(useFinancialStateStore().transactions).toEqual(toNewAccount)
    await vi.waitFor(async () => expect(await queuedUpdates('transaction')).toEqual(toNewAccount))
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

  it('un plan de doce meses no pierde ninguno mientras va a la cola', async () => {
    const plan = Array<number>(12).fill(100)
    const repainted = repaint()
    useBudgetStore().saveBudgetPlans([{ categoryId: 'food', plan }], 2027)
    await repainted

    expect(useFinancialStateStore().budgetCells.map(({ amount }) => amount)).toEqual(plan)
    // Together: closing the app halfway would leave part of the plan.
    const landed = await vi.waitFor(async () => {
      const creates = await queuedCreates('budgetEntry')
      expect(creates).not.toHaveLength(0)
      return creates
    })
    expect(landed).toHaveLength(12)

    useBudgetStore().saveBudgetPlans([{ categoryId: 'food', plan: Array(12).fill(0) }], 2027)
    const undone = await vi.waitFor(async () => {
      const amounts = (await queuedCreates('budgetEntry')).map(({ amount }) => amount)
      expect(amounts).toContain(0)
      return amounts
    })
    expect(undone).toEqual(Array(12).fill(0))
  })

  it('un plan sobre meses que ya existen entra entero en la cola', async () => {
    await startWith({
      budgetEntries: Array.from({ length: 12 }, (_, index) => ({
        id: `food-${index + 1}`,
        categoryId: 'food',
        year: 2027,
        month: index + 1,
        amount: 100,
        currency: 'EUR',
        version: 1,
      })),
    })
    useBudgetStore().saveBudgetPlans([{ categoryId: 'food', plan: Array(12).fill(0) }], 2027)

    const landed = await vi.waitFor(async () => {
      const updates = await queuedUpdates('budgetEntry')
      expect(updates).not.toHaveLength(0)
      return updates
    })
    expect(landed).toHaveLength(12)
  })

  it('el objetivo creado con su categoría llega a la cola y no deja de verse', async () => {
    const repainted = repaint()
    useGoalsStore().addSavingGoal({
      name: 'Coche',
      categoryId: null,
      targetAmount: 9000,
      newCategoryName: 'Coche nuevo',
    })
    await repainted

    expect(useFinancialStateStore().goals).toMatchObject([{ name: 'Coche' }])
    expect(useFinancialStateStore().state.categories.map(({ name }) => name)).toContain(
      'Coche nuevo',
    )
    await vi.waitFor(async () =>
      expect(await queuedCreates('goal')).toMatchObject([{ name: 'Coche', targetAmount: 9000 }]),
    )
  })

  it('la suscripción en una cuenta recién creada llega a la cola con su cargo', async () => {
    const accountId = addCashAccount()
    const repainted = repaint()
    useMovementsStore().addSubscription({
      name: 'Netflix',
      amount: 15,
      accountId,
      categoryId: 'food',
      frequency: 'yearly',
      firstChargeDate: todayISO(),
    })
    await repainted

    expect(useFinancialStateStore().subscriptions).toMatchObject([{ name: 'Netflix' }])
    await vi.waitFor(async () => {
      expect(await queuedCreates('subscription')).toMatchObject([{ accountId }])
      expect(await queuedCreates('transaction')).toMatchObject([{ accountId, amount: 15 }])
    })
  })

  it('de dos ediciones seguidas queda la última, aunque la primera espere a una cuenta nueva', async () => {
    await startWith({ transactions: [{ ...STORED_MOVEMENT, id: 't1', description: 'Cena' }] })
    const newAccountId = addCashAccount()
    const edit = (accountId: string, description: string) =>
      useMovementsStore().saveEdit('t1', {
        date: '2026-03-10',
        accountId,
        type: 'expense',
        categoryId: 'food',
        description,
        amount: '40',
      })
    edit(newAccountId, 'Primera')
    edit('cash', 'Segunda')

    await vi.waitFor(async () =>
      expect(await queuedUpdates('transaction')).toMatchObject([
        { accountId: newAccountId, description: 'Primera' },
        { accountId: 'cash', description: 'Segunda' },
      ]),
    )
  })

  it('una fila borrada no reaparece mientras su borrado va a la cola', async () => {
    await startWith({
      transactions: [{ ...STORED_MOVEMENT, id: 't1', description: 'Cena' }],
      subscriptions: [
        {
          id: 'netflix',
          name: 'Netflix',
          accountId: 'cash',
          categoryId: 'food',
          amount: 15,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2999-01-01',
          nextChargeDate: '2999-01-01',
          isActive: true,
          version: 1,
        },
      ],
      goals: [
        {
          id: 'g1',
          key: 'saving:g1',
          name: 'Viaje',
          categoryId: 'trips',
          targetAmount: 900,
          currency: 'EUR',
          version: 1,
        },
      ],
    })
    const state = useFinancialStateStore()
    const rows = () => ({
      transactions: state.transactions.length,
      subscriptions: state.subscriptions.length,
      goals: state.goals.length,
      broker: state.accounts.some(({ id }) => id === 'broker'),
      funds: state.state.categories.some(({ id }) => id === 'funds'),
    })
    expect(rows()).toEqual({
      transactions: 1,
      subscriptions: 1,
      goals: 1,
      broker: true,
      funds: true,
    })

    const repainted = repaint()
    useMovementsStore().deleteTransaction('t1')
    useMovementsStore().deleteSubscription('netflix')
    useGoalsStore().removeSavingGoal('g1')
    useSettingsStore().removeEntity('broker')
    useSettingsStore().removeCategory('funds')
    await repainted

    expect(rows()).toEqual({
      transactions: 0,
      subscriptions: 0,
      goals: 0,
      broker: false,
      funds: false,
    })
  })

  it('lo editado y borrado sin pausa se borra una sola vez, sin avisar de un fallo', async () => {
    await startWith({ transactions: [{ ...STORED_MOVEMENT, id: 't1', description: 'Cena' }] })
    const messages = recordToasts()
    const accountId = addCashAccount()
    const movements = useMovementsStore()
    const edit = (description: string) =>
      movements.saveEdit('t1', {
        date: '2026-03-10',
        accountId,
        type: 'expense',
        categoryId: 'food',
        description,
        amount: '40',
      })
    edit('Primera')
    edit('Segunda')
    movements.deleteTransaction('t1')

    const goals = useGoalsStore()
    goals.addSavingGoal({
      name: 'Coche',
      categoryId: null,
      targetAmount: 9000,
      newCategoryName: 'Coche nuevo',
    })
    goals.removeSavingGoal(useFinancialStateStore().goals[0]!.id)

    await vi.waitFor(async () =>
      expect((await queued()).filter(({ action }) => action === 'remove')).toHaveLength(1),
    )
    await repaint()
    expect((await queued()).filter(({ action }) => action === 'remove')).toHaveLength(1)
    expect(await queuedCreates('goal')).toEqual([])
    expect(messages.filter((message) => message.startsWith('No se pudo'))).toEqual([])
  })

  it('confirma un vencimiento que aún no ha llegado al servidor', async () => {
    const recurring = useRecurringStore()
    await recurring.addRule({
      type: 'expense',
      accountId: 'cash',
      categoryId: 'food',
      description: 'Alquiler',
      amount: 900,
      frequency: 'yearly',
      interval: 1,
      startDate: todayISO(),
    })
    // From here the occurrence is read from the queue, not from the screen.
    await repaint()
    const [due] = recurring.openPendingMovements

    expect(await recurring.confirmPending(due!.id)).toMatchObject({ accepted: true })
    expect(await queuedCreates('transaction')).toMatchObject([{ description: 'Alquiler' }])
  })
})
