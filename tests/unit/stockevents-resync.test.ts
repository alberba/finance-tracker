// @vitest-environment happy-dom
import { Effect } from 'effect'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/services/stockevents-api', () => ({
  fetchStockEventsCredentialStatus: vi.fn(),
  saveStockEventsCredential: vi.fn(),
  removeStockEventsCredential: vi.fn(),
  createStockEventsTransaction: vi.fn(),
  checkStockEventsSymbols: vi.fn(),
  fetchStockEventsWatchlists: vi.fn(),
  fetchUndelivered: vi.fn(),
  retryUndelivered: vi.fn(),
}))

import { makeState } from '../helpers/state'
import { makeMapping } from '../helpers/stockevents'
import type { Transaction } from '../../src/scripts/types'
import {
  createStockEventsTransaction,
  fetchStockEventsCredentialStatus,
  fetchStockEventsWatchlists,
  fetchUndelivered,
  removeStockEventsCredential,
  saveStockEventsCredential,
} from '../../src/services/stockevents-api'
import { ApiClientError } from '../../src/lib/client/api-error'
import { useInvestmentStore } from '../../src/stores/investment'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useMovementsStore } from '../../src/stores/movements'
import { useStockEventsStore } from '../../src/stores/stockevents'
import { useSyncStore } from '../../src/stores/sync'
import { useUiStore } from '../../src/stores/ui'

/**
 * Regression coverage for the silent-loss path: an ETH buy
 * (0.0047 @ 2110.30) was saved locally and never reached Stock Events
 * because `syncMovement` returned without a word when no synced mapping
 * resolved. These tests pin the guarantee that a skip is visible.
 */

const ethBuy: Transaction = {
  id: 'tx-eth-buy',
  date: '2026-07-15',
  month: 7,
  type: 'investment',
  accountId: 'broker',
  categoryId: 'Crypto',
  description: 'Compra 0.0047 ETH',
  amount: 9.92,
  time: '10:30',
  symbol: 'ETH',
  side: 'buy',
  unitPrice: 2110.3,
  units: 0.0047,
  fee: 0,
  movementCurrency: 'EUR',
  declared: false,
}

const btcBuy: Transaction = {
  ...ethBuy,
  id: 'tx-btc-buy',
  symbol: 'BTC',
  description: 'Compra 0.0047 BTC',
}

function seedState(transactions: Transaction[], tradesToCash = false): void {
  useFinancialStateStore().replaceState(
    makeState({
      accounts: [{ id: 'broker', kind: 'cash', name: 'Broker', openingBalance: 0 }],
      categories: [{ id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 0 }],
      transactions,
      stockEvents: {
        enabled: true,
        apiKey: '',
        tradesToCash,
        symbolMappings: [makeMapping('ETH', { targetSymbol: '' })],
      },
    }),
  )
}

function toastText(): string {
  return document.getElementById('toast')?.textContent || ''
}

beforeEach(() => {
  setActivePinia(createPinia())
  document.body.innerHTML = '<div id="toast"></div>'
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(fetchStockEventsCredentialStatus).mockReturnValue(
    Effect.succeed({ configured: true, maskedKey: 'se_live_••••3f9a' }),
  )
  vi.mocked(createStockEventsTransaction).mockReturnValue(
    Effect.succeed({
      id: 'se-tx-1',
      watchlistId: 'wl-1',
      symbol: 'ETH',
    }),
  )
  vi.mocked(fetchStockEventsWatchlists).mockReturnValue(Effect.succeed([]))
  vi.mocked(fetchUndelivered).mockReturnValue(Effect.succeed(0))
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('stockEvents syncMovement — skip warning', () => {
  it('avisa y no llama a la API cuando el símbolo no tiene mapeo sincronizado', async () => {
    seedState([btcBuy])
    const store = useStockEventsStore()
    await store.initializeCredential()
    expect(store.isConnected).toBe(true)

    const result = await store.syncMovement(btcBuy)

    expect(result).toBe('skipped')
    expect(createStockEventsTransaction).not.toHaveBeenCalled()
    expect(toastText()).toBe('Stock Events: BTC no tiene sincronización activada o lista asignada.')
    expect(console.warn).toHaveBeenCalled()
  })

  it.each([
    ['no tiene lista', btcBuy, 'BTC no tiene sincronización activada o lista asignada.'],
    ['no tiene títulos', { ...ethBuy, units: 0 }, 'el movimiento de ETH no tiene datos válidos'],
  ])('avisa sin haber abierto Configuración si %s', async (_, movement, notice) => {
    seedState([movement])

    expect(await useStockEventsStore().syncMovement(movement)).toBe('skipped')
    expect(toastText()).toContain(notice)
  })
})

it('en la demo no pregunta por la clave, no envía el movimiento ni avisa de un fallo', async () => {
  vi.stubGlobal('__FINANCE_NAMESPACE__', 'demo')
  try {
    seedState([ethBuy])

    const store = useStockEventsStore()

    await store.initializeCredential()
    expect(await store.syncMovement(ethBuy)).toBe('skipped')
    expect(fetchStockEventsCredentialStatus).not.toHaveBeenCalled()
    expect(createStockEventsTransaction).not.toHaveBeenCalled()
    expect(toastText()).toBe('')
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('stockEvents syncMovement — éxito y fallo', () => {
  it('envía la compra de ETH con el payload correcto y devuelve synced', async () => {
    seedState([ethBuy])
    const store = useStockEventsStore()
    await store.initializeCredential()

    const result = await store.syncMovement(ethBuy)

    expect(result).toBe('synced')
    expect(createStockEventsTransaction).toHaveBeenCalledTimes(1)
    expect(vi.mocked(createStockEventsTransaction).mock.calls[0]?.[0]).toMatchObject({
      watchlistId: 'wl-1',
      symbol: 'ETH.CRYPTO',
      date: '2026-07-15T10:30:00Z',
      change: 0.0047,
      price: 2110.3,
      priceCurrency: 'EUR',
      type: 'buy',
    })
    expect(toastText()).toBe('Movimiento de ETH.CRYPTO sincronizado con Stock Events.')
  })

  it('devuelve failed cuando Stock Events rechaza la petición', async () => {
    seedState([ethBuy])
    vi.mocked(createStockEventsTransaction).mockReturnValue(
      Effect.fail(
        new ApiClientError('api-error', {
          endpoint: '/api/stockevents/transactions',
          fallbackMessage: 'No se pudo sincronizar con Stock Events',
          serverMessage: 'límite alcanzado',
        }),
      ),
    )
    const store = useStockEventsStore()
    await store.initializeCredential()

    const result = await store.syncMovement(ethBuy)

    expect(result).toBe('failed')
    expect(toastText()).toBe('Stock Events: límite alcanzado')
  })
})

describe('mapeo guardado con sufijo (BTC.CRYPTO)', () => {
  beforeEach(() => {
    seedState([])
    useFinancialStateStore().commitState((draft) => {
      draft.accounts.push({ id: 'wallet', kind: 'investment', name: 'Cripto', openingBalance: 0 })
      draft.instruments = [
        {
          id: 'btc',
          type: 'crypto',
          symbol: 'BTC',
          market: 'cripto',
          currency: 'EUR',
          active: true,
        },
      ]
      draft.stockEvents.symbolMappings = [makeMapping('BTC.CRYPTO')]
    })
  })

  it('dar de alta una compra de BTC la envía a BTC.CRYPTO', async () => {
    vi.spyOn(useSyncStore(), 'queueShown').mockResolvedValue(true)

    const saved = await useInvestmentStore().addMovement({
      date: '2026-07-15',
      time: '10:30',
      side: 'buy',
      symbol: 'BTC',
      categoryId: 'Crypto',
      unitPrice: '50000',
      units: '0.01',
      fee: '0',
      currency: 'EUR',
      exchangeRate: '',
      declared: false,
      accountId: 'broker',
      destinationAccountId: 'wallet',
    })

    expect(saved).toBe(true)
    await vi.waitFor(() =>
      expect(
        vi.mocked(createStockEventsTransaction).mock.calls.map(([sent]) => sent),
      ).toMatchObject([{ symbol: 'BTC.CRYPTO', watchlistId: 'wl-1', change: 0.01 }]),
    )
  })

  it('Configuración lo cuenta como sincronizado', async () => {
    const store = useStockEventsStore()
    await store.initializeCredential()

    expect(store.canSyncSymbol('BTC')).toBe(true)
    expect(store.symbolRows).toMatchObject([{ symbol: 'BTC', sync: true }])
  })
})

describe('recordar Stock Events al editar o borrar', () => {
  const reminded = 'Hecho. Hazlo también en Stock Events.'
  const notice = async (before: Transaction, after?: Transaction) => {
    seedState([before])
    const store = useStockEventsStore()
    store.prepareReminder()
    await vi.waitFor(() => expect(store.credentialConfigured).toBe(true))
    return store.withReminder('Hecho.', [{ before, after }])
  }

  it.each<[string, Partial<Transaction>]>([
    ['los títulos', { units: 1 }],
    ['el precio', { unitPrice: 2000 }],
    ['la divisa', { exchange: { currency: 'USD', rate: 0.9, shownIn: 'base' } }],
    ['la comisión', { fee: 1 }],
    ['la fecha', { date: '2026-07-16' }],
    ['la hora', { time: '11:00' }],
    ['si es compra o venta', { side: 'sell' }],
    ['el tipo de movimiento', { type: 'expense' }],
  ])('lo recuerda si cambia %s', async (_, change) => {
    expect(await notice(ethBuy, { ...ethBuy, ...change })).toBe(reminded)
  })

  it('no lo recuerda si solo cambia lo que Stock Events no guarda', async () => {
    const after = {
      ...ethBuy,
      description: 'Otra nota',
      categoryId: null,
      accountId: 'otra',
      month: 8 as const,
      declared: true,
    }
    expect(await notice(ethBuy, after)).toBe('Hecho.')
  })

  it.each<[string, Transaction]>([
    ['sin lista para su símbolo', btcBuy],
    ['sin precio', { ...ethBuy, side: 'opening', unitPrice: 0 }],
    ['que no es de inversión', { ...ethBuy, type: 'expense' }],
  ])('no lo recuerda al borrar un movimiento %s', async (_, movement) => {
    expect(await notice(movement)).toBe('Hecho.')
  })

  it('lo recuerda al cambiar el tipo en lote, y no al cambiar la cuenta', async () => {
    seedState([ethBuy])
    vi.spyOn(useSyncStore(), 'queueShown').mockResolvedValue(true)
    await useStockEventsStore().initializeCredential()
    useUiStore().ui.txSelectedIds = [ethBuy.id]
    const change = { type: '', accountId: '', categoryId: '' }

    await useMovementsStore().applyBulkChanges({ ...change, accountId: 'otra' })
    expect(toastText()).toBe('Actualizada 1 fila.')
    await useMovementsStore().applyBulkChanges({ ...change, type: 'expense' })
    expect(toastText()).toBe('Actualizada 1 fila. Hazlo también en Stock Events.')
  })

  it('no lo recuerda sin clave de Stock Events', async () => {
    seedState([ethBuy])
    vi.mocked(fetchStockEventsCredentialStatus).mockReturnValue(
      Effect.succeed({ configured: false, maskedKey: '' }),
    )
    const store = useStockEventsStore()
    await store.initializeCredential()
    expect(store.withReminder('Hecho.', [{ before: ethBuy }])).toBe('Hecho.')
  })
})

describe('la clave guardada de Stock Events', () => {
  const ana = { configured: true, maskedKey: 'se_live_••••3f9a' }

  it('se olvida al cerrar sesión, también si la respuesta llega después', async () => {
    const sync = useSyncStore()
    sync.userId = 'ana'
    const store = useStockEventsStore()
    await store.initializeCredential()
    expect(store.maskedApiKey).toBe(ana.maskedKey)
    sync.userId = null
    expect(store.maskedApiKey).toBe('')
    expect(store.credentialConfigured).toBe(false)

    sync.userId = 'ana'
    let answer!: (status: typeof ana) => void
    vi.mocked(fetchStockEventsCredentialStatus).mockReturnValueOnce(
      Effect.promise(() => new Promise((resolve) => (answer = resolve))),
    )
    const asked = store.initializeCredential()
    await vi.waitFor(() => expect(answer).toBeDefined())
    sync.userId = 'luis'
    answer(ana)
    await asked
    expect(store.maskedApiKey).toBe('')

    vi.mocked(fetchStockEventsCredentialStatus).mockReturnValueOnce(
      Effect.succeed({ configured: true, maskedKey: 'se_live_••••77b0' }),
    )
    await store.initializeCredential()
    expect(store.maskedApiKey).toBe('se_live_••••77b0')
  })

  it('es la recién guardada aunque la consulta anterior conteste más tarde', async () => {
    const store = useStockEventsStore()
    let answer!: (status: typeof ana) => void
    vi.mocked(fetchStockEventsCredentialStatus).mockReturnValueOnce(
      Effect.promise(() => new Promise((resolve) => (answer = resolve))),
    )
    const asked = store.initializeCredential()
    await vi.waitFor(() => expect(answer).toBeDefined())
    vi.mocked(saveStockEventsCredential).mockReturnValueOnce(
      Effect.succeed({ configured: true, maskedKey: 'se_live_••••77b0' }),
    )
    await store.saveApiKey('se_live_inventada_77b0')
    answer(ana)
    await asked
    expect(store.maskedApiKey).toBe('se_live_••••77b0')
  })

  it('guardar el campo vacío no la toca; quitarla es otra acción', async () => {
    const store = useStockEventsStore()
    await store.initializeCredential()

    await store.saveApiKey('   ')
    expect(store.maskedApiKey).toBe(ana.maskedKey)
    expect(saveStockEventsCredential).not.toHaveBeenCalled()

    vi.mocked(removeStockEventsCredential).mockReturnValueOnce(
      Effect.succeed({ configured: false, maskedKey: '' }),
    )
    await store.removeApiKey()
    expect(store.credentialConfigured).toBe(false)
    expect(store.maskedApiKey).toBe('')
    expect(toastText()).toBe('Clave de Stock Events quitada.')
  })
})

describe('conexión con Stock Events', () => {
  const lists = [{ id: 'wl-1', name: 'Cartera' }] as Effect.Success<
    ReturnType<typeof fetchStockEventsWatchlists>
  >
  const failWith = (status?: number) =>
    vi.mocked(fetchStockEventsWatchlists).mockReturnValueOnce(
      Effect.fail(
        new ApiClientError(status ? 'api-error' : 'offline', {
          endpoint: '/api/stockevents/watchlists',
          fallbackMessage: '',
          status,
        }),
      ),
    )

  it.each([
    ['la rechaza', 422, 'key-rejected'],
    ['no responde', 502, 'unreachable'],
    ['no hay red', undefined, 'unreachable'],
  ])('distingue si %s y conserva las listas que ya tenía', async (_, status, problem) => {
    seedState([])
    vi.mocked(fetchStockEventsWatchlists).mockReturnValueOnce(Effect.succeed(lists))
    const store = useStockEventsStore()
    await store.loadConnection()
    failWith(status)

    await store.loadConnection()
    expect(store.connectionError).toBe(problem)
    expect(store.watchlistName('wl-1')).toBe('Cartera')

    await store.loadConnection()
    expect(store.connectionError).toBeNull()
  })

  it('al cambiar la clave no muestra las listas pedidas con la anterior', async () => {
    seedState([])
    const store = useStockEventsStore()
    let answer!: (value: typeof lists) => void
    vi.mocked(fetchStockEventsWatchlists).mockReturnValueOnce(
      Effect.promise(() => new Promise((resolve) => (answer = resolve))),
    )
    const before = store.loadConnection()
    await vi.waitFor(() => expect(answer).toBeDefined())
    vi.mocked(saveStockEventsCredential).mockReturnValueOnce(
      Effect.succeed({ configured: true, maskedKey: 'se_live_••••77b0' }),
    )

    await store.saveApiKey('se_live_inventada_77b0')
    await vi.waitFor(() => expect(store.watchlistsLoaded).toBe(true))
    answer(lists)
    await before

    expect(store.watchlists).toEqual([])
  })

  it('la primera clave activa el envío; cambiarla respeta la pausa', async () => {
    seedState([])
    const financial = useFinancialStateStore()
    financial.commitState((draft) => {
      draft.stockEvents.enabled = false
    })
    vi.spyOn(useSyncStore(), 'queueShownSettings').mockResolvedValue(true)
    vi.mocked(fetchStockEventsCredentialStatus).mockReturnValue(
      Effect.succeed({ configured: false, maskedKey: '' }),
    )
    vi.mocked(saveStockEventsCredential).mockReturnValue(
      Effect.succeed({ configured: true, maskedKey: 'se_live_••••77b0' }),
    )
    const store = useStockEventsStore()
    await store.loadConnection()

    await store.saveApiKey('se_live_inventada_77b0')
    expect(store.settings.enabled).toBe(true)

    await store.setEnabled(false)
    await store.saveApiKey('se_live_inventada_77b0')
    expect(store.settings.enabled).toBe(false)
  })
})

it('un valor con el mismo símbolo que una cripto se envía con su propio ticker', async () => {
  const coin = { id: 'moneda', type: 'crypto', symbol: 'BTC', market: 'cripto' } as const
  const share = { id: 'valor', type: 'stock', symbol: 'BTC', market: '' } as const
  seedState([])
  useFinancialStateStore().commitState((draft) => {
    draft.instruments = [coin, share].map((item) => ({ ...item, currency: 'USD', active: true }))
    draft.stockEvents.symbolMappings = [makeMapping('BTC', { instrumentId: 'valor' })]
  })

  await useStockEventsStore().syncMovement({ ...btcBuy, instrumentId: 'valor' })

  expect(vi.mocked(createStockEventsTransaction).mock.calls[0]?.[0].symbol).toBe('BTC')
})
