import 'fake-indexeddb/auto'
import { Effect } from 'effect'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createTestPinia } from '../../helpers/pinia'
import { InvalidCommandError } from '../../../src/lib/client/outbox'
import { nothingToSend } from '../../../src/lib/client/unsaved-rows'
import { useBudgetStore } from '../../../src/stores/budget'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useGoalsStore } from '../../../src/stores/goals'
import { useInvestmentStore } from '../../../src/stores/investment'
import { useMovementsStore } from '../../../src/stores/movements'
import { useRecurringStore } from '../../../src/stores/recurring'
import { useSettingsStore } from '../../../src/stores/settings'
import { useStockEventsStore } from '../../../src/stores/stockevents'
import { useSyncStore } from '../../../src/stores/sync'
import { useUiStore } from '../../../src/stores/ui'
import { useWealthStore } from '../../../src/stores/wealth'

const SUBSCRIPTION = {
  id: 'cine',
  name: 'Cine',
  amount: 10,
  currency: 'EUR',
  accountId: 'nomina',
  categoryId: 'ocio',
  frequency: 'monthly',
  startDate: '2026-01-15',
  nextChargeDate: '2026-04-15',
  isActive: true,
  version: 1,
}

const BOOTSTRAP = {
  revision: 1,
  settings: null,
  accounts: [
    { id: 'nomina', name: 'Nómina', kind: 'cash', openingBalance: 10, version: 1 },
    { id: 'fondos', name: 'Fondos', kind: 'investment', openingBalance: 0, version: 1 },
  ],
  twrLiquidityAccounts: [],
  categories: [
    { id: 'ocio', name: 'Ocio', kind: 'expense', sortOrder: 0, version: 1 },
    { id: 'coche', name: 'Coche', kind: 'saving', sortOrder: 0, version: 1 },
    { id: 'indices', name: 'Índices', kind: 'investment', sortOrder: 0, version: 1 },
  ],
  instruments: [],
  userInstruments: [],
  transactions: ['cena', 'taxi'].map((id) => ({
    id,
    date: '2026-03-10',
    type: 'expense',
    accountId: 'nomina',
    destinationAccountId: null,
    categoryId: 'ocio',
    description: id,
    amount: 30,
    currency: 'EUR',
    time: null,
    declared: false,
    accountingMonth: null,
    operation: null,
    version: 1,
    createdAt: '2026-03-10T10:00:00.000Z',
  })),
  subscriptions: [SUBSCRIPTION],
  recurringRules: [],
  pendingMovements: [],
  budgetEntries: [
    {
      id: 'b1',
      categoryId: 'ocio',
      year: 2026,
      month: 1,
      amount: 100,
      currency: 'EUR',
      version: 1,
    },
  ],
  goals: [
    {
      id: 'g1',
      key: 'saving:g1',
      name: 'Coche',
      categoryId: 'coche',
      targetAmount: 900,
      currency: 'EUR',
      version: 1,
    },
  ],
  contributions: [],
  wealthSnapshots: [],
  stockeventsSymbolMappings: [],
  stockeventsCashSyncEntries: [],
  integrationConnections: [],
  providerOperations: [],
  movementLinks: [],
}

let users = 0
let toasts: string[]

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 20) })
  setActivePinia(createTestPinia())
  toasts = []
  vi.stubGlobal('navigator', { onLine: true })
  const toast = {
    dataset: {},
    hasAttribute: () => false,
    set textContent(message: string) {
      toasts.push(message)
    },
  }
  vi.stubGlobal('document', {
    getElementById: () => toast,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/bootstrap') return Response.json(BOOTSTRAP)
      if (url.startsWith('/api/changes')) return Response.json({ revision: 1, changes: [] })
      throw new TypeError('sin red')
    }),
  )
  await useSyncStore().init(`user-actions-not-saved-${(users += 1)}`)
  expect(useFinancialStateStore().state.goals).toHaveLength(1)
})

afterEach(async () => {
  vi.restoreAllMocks()
  await useSyncStore().dispose()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** From now on the queue takes no write, as with a full disk. */
function breakQueue(): void {
  const { transaction } = IDBDatabase.prototype
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    stores,
    mode,
  ) {
    if (mode === 'readwrite' && this.name.includes('outbox'))
      throw new DOMException('Sin espacio', 'QuotaExceededError')
    return transaction.call(this, stores, mode)
  })
}

/** Opens the app again on this device. */
async function restart(userId: string): Promise<void> {
  await useSyncStore().dispose()
  setActivePinia(createTestPinia())
  await useSyncStore().init(userId)
}

const shown = () => structuredClone(useFinancialStateStore().state)

const goal = { name: 'Moto', categoryId: 'coche', targetAmount: 3000 }
const subscription = {
  name: 'Teatro',
  amount: 20,
  accountId: 'nomina',
  categoryId: 'ocio',
  frequency: 'monthly' as const,
}
const GOAL = 'No se pudo guardar el objetivo. Inténtalo de nuevo.'
const SUBSCRIPTION_NOT_SAVED = 'No se pudo guardar la suscripción. Inténtalo de nuevo.'

const movement = {
  date: '2026-03-12',
  month: 3 as const,
  type: 'expense' as const,
  accountId: 'nomina',
  categoryId: 'ocio',
  description: 'Cine',
  amount: 12,
}
const MOVEMENT = 'No se pudo guardar el movimiento. Inténtalo de nuevo.'
const NOT_ON_DEVICE = 'No se pudo guardar la vinculación en este dispositivo.'
const select = (ids: string[]) => (useUiStore().ui.txSelectedIds = ids)

const buyNewSymbol = () =>
  useInvestmentStore().addMovement({
    date: '2026-03-12',
    time: '10:00',
    side: 'buy',
    symbol: 'VWCE',
    categoryId: 'indices',
    unitPrice: '100',
    units: '2',
    fee: '0',
    currency: 'EUR',
    exchangeRate: '',
    declared: false,
    accountId: 'nomina',
    destinationAccountId: 'fondos',
  })

const ACTIONS: Array<[string, () => Promise<boolean>, string]> = [
  [
    'guardar un plan de presupuesto',
    () => useBudgetStore().saveBudgetPlan('ocio', 2026, Array(12).fill(200)),
    'No se pudo guardar el presupuesto. Inténtalo de nuevo.',
  ],
  [
    'editar un mes del presupuesto',
    () => useBudgetStore().updateBudgetValue('ocio', 2026, 2, 200),
    'No se pudo guardar el presupuesto. Inténtalo de nuevo.',
  ],
  [
    'crear un objetivo con su categoría',
    () => useGoalsStore().addSavingGoal({ ...goal, newCategoryName: 'Moto' }),
    GOAL,
  ],
  ['editar un objetivo', () => useGoalsStore().updateSavingGoal('g1', goal), GOAL],
  [
    'repartir el ahorro',
    () => useGoalsStore().setSavingGoalMonthlyAmounts({ g1: 50 }),
    'No se pudo guardar la aportación. Inténtalo de nuevo.',
  ],
  [
    'eliminar un objetivo',
    () => useGoalsStore().removeSavingGoal('g1'),
    'No se pudo eliminar el objetivo. Inténtalo de nuevo.',
  ],
  [
    'activar Stock Events',
    () => useStockEventsStore().setEnabled(true),
    'No se pudo guardar. Inténtalo de nuevo.',
  ],
  [
    'mover el efectivo en Stock Events',
    () => useStockEventsStore().setTradesToCash(true),
    'No se pudo guardar. Inténtalo de nuevo.',
  ],
  [
    'crear una suscripción ya cobrada',
    () => useMovementsStore().addSubscription({ ...subscription, firstChargeDate: '2026-03-15' }),
    SUBSCRIPTION_NOT_SAVED,
  ],
  [
    'editar una suscripción',
    () =>
      useMovementsStore().updateSubscription('cine', {
        ...subscription,
        nextChargeDate: '2026-04-20',
      }),
    SUBSCRIPTION_NOT_SAVED,
  ],
  [
    'pausar una suscripción',
    () => useMovementsStore().setSubscriptionActive('cine', false),
    SUBSCRIPTION_NOT_SAVED,
  ],
  [
    'eliminar una suscripción',
    () => useMovementsStore().deleteSubscription('cine'),
    'No se pudo eliminar la suscripción. Inténtalo de nuevo.',
  ],
  [
    'cerrar el mes de Patrimonio',
    () => useWealthStore().saveSnapshot([{ id: 'nomina', value: 99 }], { month: 2 }),
    'No se pudo guardar el mes. Inténtalo de nuevo.',
  ],
  ['apuntar un movimiento', () => useMovementsStore().addTransaction(movement), MOVEMENT],
  [
    'editar un movimiento',
    () => useMovementsStore().saveEdit('cena', { ...movement, amount: '45' }),
    MOVEMENT,
  ],
  [
    'eliminar un movimiento',
    () => useMovementsStore().deleteTransaction('cena'),
    'No se pudo eliminar el movimiento. Inténtalo de nuevo.',
  ],
  [
    'recuperar un movimiento eliminado',
    async () => {
      const [stored] = useFinancialStateStore().transactions
      return (await useMovementsStore().restoreTransaction(stored!)) !== null
    },
    MOVEMENT,
  ],
  [
    'cambiar varios movimientos',
    () => {
      select(['cena', 'taxi'])
      return useMovementsStore().applyBulkChanges({ type: 'income', accountId: '', categoryId: '' })
    },
    'No se pudieron guardar los cambios. Inténtalo de nuevo.',
  ],
  [
    'eliminar varios movimientos',
    () => {
      select(['cena', 'taxi'])
      return useMovementsStore().deleteSelected()
    },
    'No se pudieron eliminar los movimientos. Inténtalo de nuevo.',
  ],
  [
    'apuntar una compra de un símbolo nuevo',
    buyNewSymbol,
    'No se pudo guardar el movimiento de inversión. Inténtalo de nuevo.',
  ],
]

it.each(ACTIONS)(
  '%s sin poder guardarlo avisa y deja lo que había',
  async (_action, act, notice) => {
    const before = shown()
    breakQueue()

    expect(await act()).toBe(false)

    expect(shown()).toEqual(before)
    expect(toasts.at(-1)).toBe(notice)
  },
)

it.each(ACTIONS)(
  '%s sin almacenamiento avisa de que no se guarda',
  async (_action, act, notice) => {
    const state = shown()
    await useSyncStore().dispose()
    setActivePinia(createTestPinia())
    useFinancialStateStore().replaceState(state)
    vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(() => {
      throw new DOMException('Sin acceso', 'SecurityError')
    })
    await expect(useSyncStore().init('sin-almacenamiento')).rejects.toThrow()

    expect(await act()).toBe(false)

    expect(toasts.at(-1)).toBe(notice)
  },
)

it.each(ACTIONS)(
  '%s pide confirmación al salir solo hasta que está guardado en el dispositivo',
  async (_action, act) => {
    const page = new EventTarget()
    vi.stubGlobal('window', page)
    const asksToLeave = () => !page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    expect(asksToLeave()).toBe(false)

    const saved = act()

    expect(asksToLeave()).toBe(true)
    expect(await saved).toBe(true)
    await vi.waitFor(() => expect(asksToLeave()).toBe(false))
  },
)

/** Only this entity's writes meet `before`; the rest reach the queue. */
function interceptQueue(entityType: string, before: () => Effect.Effect<null>): void {
  const sync = useSyncStore()
  const enqueue = sync.enqueueCommandEffect
  vi.spyOn(sync, 'enqueueCommandEffect').mockImplementation((command) =>
    'entityType' in command && command.entityType === entityType ? before() : enqueue(command),
  )
}

it('si falla solo la categoría nueva, el objetivo tampoco se guarda', async () => {
  const before = shown()
  interceptQueue('category', () => Effect.succeed(null))

  expect(await useGoalsStore().addSavingGoal({ ...goal, newCategoryName: 'Moto' })).toBe(false)

  expect(shown()).toEqual(before)
  expect(await useSyncStore().listPending()).toEqual([])
})

it('un mes que aún espera su turno sigue en pantalla si falla otro cambio', async () => {
  let release = (): void => {}
  const waiting = new Promise<null>((resolve) => (release = () => resolve(null)))
  interceptQueue('account', () => Effect.promise(() => waiting))
  void useSettingsStore().addEntity('cash', 'Ahorro', '0')
  const accountId = useFinancialStateStore().cashAccounts.find(({ name }) => name === 'Ahorro')!.id
  const closed = useWealthStore().saveSnapshot([{ id: accountId, value: 99 }], { month: 2 })

  await useSyncStore().repaintSaved()

  expect(shown().wealthSnapshots).toMatchObject([{ month: 2, balances: { [accountId]: 99 } }])
  release()
  expect(await closed).toBe(true)
})

it('una compra que no se guarda no llega a Stock Events', async () => {
  const sent = vi.spyOn(useStockEventsStore(), 'syncMovement').mockResolvedValue('synced')
  breakQueue()

  expect(await buyNewSymbol()).toBe(false)

  expect(sent).not.toHaveBeenCalled()
})

const pending = () => useSyncStore().listPending()

const editedGoal = (changes: object = {}) =>
  useGoalsStore().updateSavingGoal('g1', { ...goal, ...changes })
const editedSubscription = (changes: object = {}) =>
  useMovementsStore().updateSubscription('cine', {
    ...subscription,
    nextChargeDate: '2026-04-20',
    ...changes,
  })
const editedMovement = (changes: object = {}) =>
  useMovementsStore().saveEdit('cena', { ...movement, amount: '45', ...changes })
const closedMonth = (value = 99, filled?: true) =>
  useWealthStore().saveSnapshot([{ id: 'nomina', value, filled }], { month: 2 })

it.each<[string, () => Promise<boolean>, string]>([
  ['un objetivo', editedGoal, 'Objetivo de ahorro guardado.'],
  [
    'el reparto del ahorro',
    () => useGoalsStore().setSavingGoalMonthlyAmounts({ g1: 50 }),
    'Aportación guardada.',
  ],
  ['una suscripción', editedSubscription, 'Suscripción actualizada.'],
  [
    'una suscripción pausada',
    () => useMovementsStore().setSubscriptionActive('cine', false),
    'Suscripción pausada.',
  ],
  ['un mes de Patrimonio', closedMonth, 'Snapshot de febrero guardado.'],
  ['un movimiento', editedMovement, 'Movimiento actualizado.'],
])(
  'volver a guardar %s sin cambiar nada dice guardado y no envía nada',
  async (_row, act, saved) => {
    expect(await act()).toBe(true)
    const [before, sent] = [shown(), await pending()]
    expect(sent).not.toEqual([])
    toasts.length = 0
    breakQueue()

    expect(await act()).toBe(true)

    expect(toasts).toEqual([saved])
    expect(shown()).toEqual(before)
    expect(await pending()).toEqual(sent)
  },
)

it.each<[string, () => Promise<boolean>, () => Promise<boolean>, string]>([
  ['un objetivo', editedGoal, () => editedGoal({ targetAmount: 5000 }), GOAL],
  [
    'una suscripción',
    editedSubscription,
    () => editedSubscription({ amount: 35 }),
    SUBSCRIPTION_NOT_SAVED,
  ],
  [
    'un mes de Patrimonio',
    closedMonth,
    () => closedMonth(120),
    'No se pudo guardar el mes. Inténtalo de nuevo.',
  ],
  ['un movimiento', editedMovement, () => editedMovement({ description: 'Teatro' }), MOVEMENT],
])(
  'cambiar un solo campo de %s sin poder guardarlo vuelve a la edición anterior',
  async (_row, first, second, notice) => {
    await first()
    const [before, sent] = [shown(), await pending()]
    breakQueue()

    expect(await second()).toBe(false)

    expect(shown()).toEqual(before)
    expect(await pending()).toEqual(sent)
    expect(toasts.at(-1)).toBe(notice)
  },
)

it('un mes cerrado con el saldo que rellenó la app tampoco se da por guardado si no se guarda', async () => {
  const before = shown()
  breakQueue()

  expect(await closedMonth(10, true)).toBe(false)

  expect(shown()).toEqual(before)
  expect(toasts.at(-1)).toBe('No se pudo guardar el mes. Inténtalo de nuevo.')
})

it('si no se guarda el avance de una suscripción cobrada, avisa', async () => {
  vi.setSystemTime(new Date(2026, 3, 16))
  interceptQueue('subscription', () => Effect.succeed(null))

  await useMovementsStore().refreshSubscriptions()

  expect(await pending()).toMatchObject([{ command: { entityType: 'transaction' } }])
  expect(toasts).toEqual([SUBSCRIPTION_NOT_SAVED])
})

it.each<[string, (id: string) => Promise<boolean>]>([
  ['uno a uno', (id) => useMovementsStore().deleteTransaction(id)],
  ['en lote', (id) => useMovementsStore().deleteTransactions([id])],
])(
  'borrar %s un cargo cuya suscripción no guardó el avance no lo trae de vuelta al abrir',
  async (_how, remove) => {
    const userId = useSyncStore().userId!
    const charges = () =>
      shown()
        .transactions.filter((row) => row.subscriptionId === 'cine')
        .toSorted((a, b) => a.date.localeCompare(b.date))
    vi.setSystemTime(new Date(2026, 5, 16))
    interceptQueue('subscription', () => Effect.succeed(null))
    await useMovementsStore().refreshSubscriptions()
    vi.mocked(useSyncStore().enqueueCommandEffect).mockRestore()
    expect(charges()).toHaveLength(3)

    expect(await remove(charges()[1]!.id)).toBe(true)
    await restart(userId)

    expect(charges().map(({ date }) => date)).toEqual(['2026-04-15', '2026-06-15'])
    expect(shown().subscriptions).toMatchObject([{ nextChargeDate: '2026-07-15' }])
  },
)

it('un cargo no se borra si no se puede guardar el avance de su suscripción', async () => {
  vi.setSystemTime(new Date(2026, 3, 16))
  interceptQueue('subscription', () => Effect.succeed(null))
  await useMovementsStore().refreshSubscriptions()
  const before = shown()
  const charge = before.transactions.find((row) => row.subscriptionId === 'cine')!

  expect(await useMovementsStore().deleteTransaction(charge.id)).toBe(false)

  expect(shown()).toEqual(before)
  expect(toasts.at(-1)).toBe('No se pudo eliminar el movimiento. Inténtalo de nuevo.')
})

describe('si no se puede guardar el cobro vencido de una suscripción', () => {
  const store = () => useMovementsStore()
  const actions: Array<[string, () => Promise<boolean>]> = [
    ['eliminarla', () => store().deleteSubscription('cine')],
    ['pausarla', () => store().setSubscriptionActive('cine', false)],
    [
      'editarla',
      () =>
        store().updateSubscription('cine', {
          ...subscription,
          nextChargeDate: SUBSCRIPTION.nextChargeDate,
        }),
    ],
  ]

  it.each(actions)('%s no cambia nada, avisa y se puede repetir', async (_action, act) => {
    vi.setSystemTime(new Date(2026, 3, 16))
    const before = shown()
    const enqueue = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(() => {
      throw new DOMException('Sin espacio', 'QuotaExceededError')
    })

    expect(await act()).toBe(false)
    expect(enqueue).toHaveBeenCalled()
    expect(shown()).toEqual(before)
    expect(await pending()).toEqual([])
    expect(toasts.at(-1)).toBe('No se pudo guardar el movimiento.')

    expect(await act()).toBe(true)
    expect(shown().transactions.filter((row) => row.subscriptionId === 'cine')).toHaveLength(1)
  })

  it('al crearla, la suscripción se guarda y el cobro se hace una vez al volver a abrir', async () => {
    const userId = useSyncStore().userId!
    const { add } = IDBObjectStore.prototype
    const enqueue = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore,
      value,
      key,
    ) {
      if (value.command?.entityType === 'transaction')
        throw new DOMException('Sin espacio', 'QuotaExceededError')
      return add.call(this, value, key)
    })

    const input = { ...subscription, firstChargeDate: '2026-03-20' }
    expect(await store().addSubscription(input)).toBe(true)
    const notice = toasts.at(-1)
    enqueue.mockRestore()

    await restart(userId)
    await restart(userId)
    const { subscriptions, transactions } = shown()
    const created = subscriptions.filter(({ name }) => name === 'Teatro')
    expect(created).toMatchObject([{ nextChargeDate: '2026-04-20' }])
    expect(
      transactions.filter(({ subscriptionId }) => subscriptionId === created[0]!.id),
    ).toMatchObject([{ date: '2026-03-20', amount: 20 }])
    expect(notice).toBe(
      'Suscripción guardada. Lo que falta por guardar se reintentará al abrir la app.',
    )
  })

  it.each(actions.slice(0, 2))(
    'al arrancar, %s después no pierde los gastos',
    async (_action, act) => {
      const userId = useSyncStore().userId!
      vi.setSystemTime(new Date(2026, 5, 16))
      const enqueue = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => {
        throw new DOMException('Sin espacio', 'QuotaExceededError')
      })
      await restart(userId)
      expect(enqueue).toHaveBeenCalled()
      enqueue.mockRestore()

      expect(await act()).toBe(true)

      await restart(userId)
      expect(
        shown()
          .transactions.filter((row) => row.subscriptionId === 'cine')
          .map(({ date }) => date)
          .toSorted(),
      ).toEqual(['2026-04-15', '2026-05-15', '2026-06-15'])
    },
  )

  it.each(actions)('con su cuenta borrada, sin cobro posible, %s sí se guarda', async (_a, act) => {
    vi.setSystemTime(new Date(2026, 3, 16))
    useFinancialStateStore().commitState((draft) => {
      draft.subscriptions[0]!.accountId = 'borrada'
    })

    expect(await act()).toBe(true)
  })
})

it.each<[string, () => Promise<boolean>, () => Promise<boolean>, () => object[], object]>([
  [
    'una suscripción',
    () => useMovementsStore().setSubscriptionActive('cine', false),
    () => editedSubscription({ name: 'Circo' }),
    () => shown().subscriptions,
    { id: 'cine', name: 'Circo', active: true },
  ],
  [
    'un mes de Patrimonio',
    () => closedMonth(120),
    () => useWealthStore().saveSnapshot([{ id: 'ahorro', value: 7 }], { month: 2 }),
    () => shown().wealthSnapshots,
    { month: 2, balances: { nomina: 99, ahorro: 7 } },
  ],
])(
  'si falla la primera de dos ediciones seguidas de %s, solo queda en pantalla la segunda',
  async (_row, first, second, rows, expected) => {
    await closedMonth()
    vi.spyOn(useSyncStore(), 'enqueueCommandEffect').mockReturnValueOnce(Effect.succeed(null))
    vi.spyOn(useSyncStore(), 'mergeIntoPendingCreateEffect').mockReturnValueOnce(
      Effect.fail(new InvalidCommandError([])),
    )

    expect(await Promise.all([first(), second()])).toEqual([false, true])

    await vi.waitFor(() => expect(rows()).toMatchObject([expected]))
  },
)

const renamedAccount = () => useSettingsStore().saveEntity('nomina', 'Nómina nueva', 10)

it.each<[string, () => Promise<boolean>]>([
  ['un objetivo', editedGoal],
  ['el reparto del ahorro', () => useGoalsStore().setSavingGoalMonthlyAmounts({ g1: 50 })],
  ['una suscripción', editedSubscription],
  ['un mes de Patrimonio', closedMonth],
  ['un movimiento', editedMovement],
  ['una cuenta', renamedAccount],
  ['el tipo de una cuenta', () => useSettingsStore().changeEntityKind('nomina', 'investment')],
])('repetir la edición de %s mientras se escribe no dice guardado si falla', async (_row, act) => {
  const before = shown()
  breakQueue()

  expect(await Promise.all([act(), act()])).toEqual([false, false])

  await vi.waitFor(() => expect(shown()).toEqual(before))
  expect(toasts.filter((toast) => /guardad[oa]\.|actualizad[oa]\./.test(toast))).toEqual([])
})

it('lo que falló sigue sin darse por guardado aunque otra edición posterior sí se guarde', async () => {
  const sync = useSyncStore()
  let release = (): void => {}
  const landing = new Promise<boolean>((resolve) => (release = () => resolve(true)))
  const failed = sync.queueShown('goals', ['g1'], async () => false)
  const later = sync.queueShown('goals', ['g1'], () => landing)
  expect(await failed).toBe(false)

  const repeated = sync.publishShown('goals', ['g1'], nothingToSend('g1'), false)
  release()

  expect(await Promise.all([later, repeated])).toEqual([true, false])
})

it.each<[string, () => Promise<boolean>]>([
  [
    'un movimiento',
    () => {
      const [movement] = useFinancialStateStore().transactions
      return useMovementsStore().saveEdit('borrado', { ...movement, amount: '45' })
    },
  ],
  ['una cuenta', () => useSettingsStore().saveEntity('borrado', 'Ahorros', 10)],
  [
    'un objetivo',
    () =>
      useGoalsStore().updateSavingGoal('borrado', {
        name: 'Coche',
        categoryId: 'coche',
        targetAmount: 1000,
      }),
  ],
  [
    'una suscripción',
    () => {
      const [subscription] = useFinancialStateStore().subscriptions
      return useMovementsStore().updateSubscription('borrado', subscription)
    },
  ],
  [
    'la pausa de una suscripción',
    () => useMovementsStore().setSubscriptionActive('borrado', false),
  ],
])('guardar %s que se borró en otro dispositivo dice que ya no existe', async (_what, save) => {
  expect(await save()).toBe(false)
  expect(toasts).toEqual(['Ya no existe: se borró en otro dispositivo.'])
})

it.each<[string, Date, () => Promise<unknown>]>([
  ['al abrir', new Date(2026, 2, 20), () => useRecurringStore().refreshPending()],
  ['al cambiar de día', new Date(2026, 3, 16), () => useSyncStore().syncNow()],
])(
  'el vencimiento de una regla que no se pudo guardar %s se crea una vez en la siguiente pasada',
  async (_when, today, generate) => {
    const rule = {
      id: 'alquiler',
      name: 'Alquiler',
      type: 'expense',
      accountId: 'nomina',
      destinationAccountId: null,
      categoryId: 'ocio',
      amount: 900,
      currency: 'EUR',
      frequency: 'monthly',
      interval: 1,
      startDate: '2026-03-15',
      endDate: null,
      lastExecutionDate: today.getMonth() === 2 ? null : '2026-03-15',
      nextRunDate: today.getMonth() === 2 ? '2026-03-15' : '2026-04-15',
      status: 'active',
      version: 1,
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/bootstrap') return Response.json({ ...BOOTSTRAP, recurringRules: [rule] })
        if (url.startsWith('/api/changes')) return Response.json({ revision: 1, changes: [] })
        throw new TypeError('sin red')
      }),
    )
    await restart(`user-actions-not-saved-${(users += 1)}`)
    vi.setSystemTime(today)
    breakQueue()
    await generate()
    await useSyncStore().syncNow()
    await useSyncStore().syncNow()
    expect(toasts.filter((message) => message.includes(NOT_ON_DEVICE))).toHaveLength(1)
    expect(shown().pendingMovements).toEqual([])
    vi.mocked(IDBDatabase.prototype.transaction).mockRestore()

    await useSyncStore().syncNow()
    await useSyncStore().syncNow()

    const created = (await pending()).filter(
      ({ command }) => command.action === 'create' && command.entityType === 'pendingMovement',
    )
    expect(created).toHaveLength(1)
    expect(shown().pendingMovements).toHaveLength(1)
  },
)

it('un cambio a medias que no se puede guardar avisa una vez al día, hasta que un guardado funcione', async () => {
  const told = () => toasts.filter((message) => message.startsWith('No se pudo encolar')).length
  const cycles = async () => {
    for (let cycle = 0; cycle < 3; cycle += 1) await useSyncStore().syncNow()
  }

  // The rule is accepted, and what it generates cannot be stored after it.
  const { transaction } = IDBDatabase.prototype
  let writes = 0
  vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (
    this: IDBDatabase,
    stores,
    mode,
  ) {
    if (mode === 'readwrite' && this.name.includes('outbox') && (writes += 1) > 1)
      throw new DOMException('Sin espacio', 'QuotaExceededError')
    return transaction.call(this, stores, mode)
  })
  const added = await useRecurringStore().addRule({
    type: 'expense',
    accountId: 'nomina',
    categoryId: 'ocio',
    description: 'Alquiler',
    amount: 900,
    frequency: 'yearly',
    interval: 1,
    startDate: '2026-03-15',
  })
  expect(added).toBe(true)
  await cycles()
  expect(told()).toBe(1)

  vi.setSystemTime(new Date(2026, 2, 21))
  await cycles()
  expect(told()).toBe(2)

  // What the user asks for is told every time.
  const [due] = useRecurringStore().openPendingMovements
  expect(await useRecurringStore().confirmPending(due!.id)).toMatchObject({ accepted: false })
  expect(told()).toBe(3)

  vi.mocked(IDBDatabase.prototype.transaction).mockRestore()
  await cycles()
  breakQueue()
  // The next occurrence, with the same day on the clock.
  await useRecurringStore().refreshPending('2027-03-16')
  expect(told()).toBe(4)
})
