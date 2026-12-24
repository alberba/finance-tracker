import 'fake-indexeddb/auto'
import { Effect } from 'effect'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createTestPinia } from '../../helpers/pinia'
import { useFinancialStateStore } from '../../../src/stores/financial-state'
import { useMarketStore } from '../../../src/stores/market'
import { useSettingsStore } from '../../../src/stores/settings'
import { useSyncStore } from '../../../src/stores/sync'

const BOOTSTRAP = {
  revision: 1,
  settings: null,
  accounts: [
    { id: 'nomina', name: 'Nómina', kind: 'cash', openingBalance: 10, version: 1 },
    { id: 'ahorro', name: 'Ahorro', kind: 'cash', openingBalance: 0, version: 1 },
  ],
  twrLiquidityAccounts: [{ accountId: 'nomina' }],
  categories: [
    { id: 'casa', name: 'Casa', kind: 'expense', sortOrder: 0, version: 1 },
    { id: 'ocio', name: 'Ocio', kind: 'expense', sortOrder: 1, version: 1 },
  ],
  instruments: [
    {
      id: 'vwce',
      symbol: 'VWCE',
      market: '',
      assetClass: 'etf',
      currency: 'EUR',
      provider: 'yahoo',
      userInstrument: { id: 'link' },
    },
  ],
  userInstruments: [{ id: 'link', instrumentId: 'vwce', version: 1 }],
  transactions: [],
  subscriptions: [],
  recurringRules: [],
  pendingMovements: [],
  budgetEntries: [],
  goals: [],
  contributions: [],
  wealthSnapshots: [],
  stockeventsSymbolMappings: [],
  stockeventsCashSyncEntries: [],
  integrationConnections: [],
  providerOperations: [],
  movementLinks: [],
}

let users = 0
let changes: { revision: number; changes: unknown[] }
let toasts: string[]

beforeEach(async () => {
  setActivePinia(createTestPinia())
  changes = { revision: 1, changes: [] }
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
      if (url.startsWith('/api/changes')) return Response.json(changes)
      throw new TypeError('sin red')
    }),
  )
  await useSyncStore().init(`settings-not-saved-${(users += 1)}`)
  expect(nameOf('ocio')).toBe('Ocio')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await useSyncStore().dispose()
  vi.unstubAllGlobals()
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

const shown = () => {
  const { accounts, categories, instruments, twrLiquidityAccountIds } =
    useFinancialStateStore().state
  return structuredClone({ accounts, categories, instruments, twrLiquidityAccountIds })
}
const nameOf = (id: string) => shown().categories.find((category) => category.id === id)?.name

it.each<[string, () => Promise<unknown>, string]>([
  [
    'añadir un activo',
    () => useSettingsStore().addEntity('investment', 'Fondo', '5'),
    'No se pudo guardar. Inténtalo de nuevo.',
  ],
  [
    'eliminar una cuenta',
    () => useSettingsStore().removeEntity('nomina'),
    'No se pudo eliminar. Inténtalo de nuevo.',
  ],
  [
    'ordenar las categorías',
    () => useSettingsStore().reorderCategory('expense', 'ocio', 'up'),
    'No se pudo guardar el orden.',
  ],
  [
    'cambiar el símbolo de cotización',
    () => useMarketStore().setQuoteTicker('vwce', 'VWCE.DE'),
    'No se pudo guardar la cotización.',
  ],
])('%s sin poder guardarlo avisa y deja lo que había', async (_action, act, notice) => {
  const before = shown()
  breakQueue()

  expect(await act()).toBe(false)

  await vi.waitFor(() => expect(shown()).toEqual(before))
  expect(toasts.at(-1)).toBe(notice)
})

it('dos cambios seguidos de la misma fila que fallan dejan el nombre guardado', async () => {
  breakQueue()
  const settings = useSettingsStore()

  const renames = [settings.renameCategory('ocio', 'N1'), settings.renameCategory('ocio', 'N2')]
  expect(nameOf('ocio')).toBe('N2')

  expect(await Promise.all(renames)).toEqual([false, false])
  expect(nameOf('ocio')).toBe('Ocio')
})

it('si falla mientras llega un cambio de otro dispositivo, queda el del otro dispositivo', async () => {
  const sync = useSyncStore()
  let fail = (): void => {}
  const failing = new Promise<null>((resolve) => (fail = () => resolve(null)))
  vi.spyOn(sync, 'enqueueCommandEffect').mockReturnValue(Effect.promise(() => failing))
  const renamed = useSettingsStore().renameCategory('ocio', 'Planes')

  const [, ocio] = BOOTSTRAP.categories
  changes = {
    revision: 2,
    changes: [
      {
        entityType: 'category',
        entityId: 'ocio',
        changeType: 'update',
        payload: JSON.stringify({ ...ocio, name: 'Tiempo libre', version: 2 }),
      },
    ],
  }
  await sync.syncNow()
  expect(sync.revision).toBe(2)
  expect(nameOf('ocio')).toBe('Planes')

  fail()
  expect(await renamed).toBe(false)
  expect(nameOf('ocio')).toBe('Tiempo libre')
})

it('la liquidez que espera en la cola sigue marcada cuando falla otro cambio', async () => {
  const settings = useSettingsStore()
  expect(await settings.setLiquidity('ahorro', true)).toBe(true)
  breakQueue()

  expect(await settings.renameCategory('ocio', 'Planes')).toBe(false)

  expect(shown().twrLiquidityAccountIds).toEqual(['nomina', 'ahorro'])
})
