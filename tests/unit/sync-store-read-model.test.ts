import 'fake-indexeddb/auto'
import { Effect } from 'effect'
import { setActivePinia } from 'pinia'
import { memoryStorage } from '../helpers/memory-storage'
import { createTestPinia } from '../helpers/pinia'
import { enqueueCommand } from '../helpers/sync-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({ isDemoMode: () => false }))

import { quoteSourceKey } from '../../src/domain/investment/symbol-matching'
import { rememberQuotes, rememberRates } from '../../src/lib/client/market-memory'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useMarketStore } from '../../src/stores/market'
import { useSyncStore } from '../../src/stores/sync'

const EMPTY = {
  revision: 0,
  settings: null,
  accounts: [],
  categories: [],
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
const REMOTE_ACCOUNT = {
  id: 'remote-account',
  name: 'Cuenta remota',
  kind: 'cash',
  currency: 'EUR',
  openingBalance: 15,
  version: 1,
}
function json(body: unknown) {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
}

describe('review: read model across devices', () => {
  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('window', new EventTarget())
    setActivePinia(createTestPinia())
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('does not present seed accounts after bootstrap fails on a fresh device', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/bootstrap'
          ? new Response('Worker exceeded resource limits (1102)', { status: 503 })
          : json({ revision: 0, changes: [] }),
      ),
    )
    await useSyncStore().init('review-fresh-failure')
    expect(useFinancialStateStore().accounts).toEqual([])
  })

  it('projects received changes when the full bootstrap download fails', async () => {
    let initial = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/bootstrap')
          return initial ? json(EMPTY) : new Response('1102', { status: 503 })
        return json(
          initial
            ? { revision: 0, changes: [] }
            : {
                revision: 1,
                changes: [
                  {
                    entityType: 'account',
                    entityId: REMOTE_ACCOUNT.id,
                    changeType: 'create',
                    payload: JSON.stringify(REMOTE_ACCOUNT),
                  },
                ],
              },
        )
      }),
    )
    const sync = useSyncStore()
    await sync.init('review-incremental-failure')
    initial = false
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(sync.revision).toBe(1))
    await vi.waitFor(() => expect(sync.syncStatus).toBe('idle'))
    // The received row reaches the State with its version (#624): that is
    // what a later edit will base on.
    expect(
      useFinancialStateStore().accounts.find((account) => account.id === REMOTE_ACCOUNT.id)
        ?.version,
    ).toBe(REMOTE_ACCOUNT.version)
    expect(useFinancialStateStore().accounts.map((account) => account.name)).toContain(
      REMOTE_ACCOUNT.name,
    )
  })

  it('retains an investment operation when a same-version incremental row omits it', async () => {
    const transaction = {
      id: 'remote-investment',
      accountId: REMOTE_ACCOUNT.id,
      categoryId: null,
      type: 'investment',
      date: '2026-09-12',
      description: 'Compra VWCE',
      amount: 1206.2,
      currency: 'EUR',
      version: 1,
      tradeDetail: {
        symbol: 'VWCE',
        side: 'buy',
        units: 10,
        unitPrice: 120.5,
        fee: 1.2,
        currency: 'EUR',
      },
    }
    // A same-version partial row: no operation fields at all (#307/#623).
    const { tradeDetail: _omitted, ...changeRest } = transaction
    void _omitted
    const transactionChange = { ...changeRest, declared: true }
    let initial = true
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/bootstrap')
          return initial
            ? json({ ...EMPTY, accounts: [REMOTE_ACCOUNT], transactions: [transaction] })
            : new Response('1102', { status: 503 })
        return json(
          initial
            ? { revision: 0, changes: [] }
            : {
                revision: 1,
                changes: [
                  {
                    entityType: 'transaction',
                    entityId: transaction.id,
                    changeType: 'update',
                    payload: JSON.stringify(transactionChange),
                  },
                ],
              },
        )
      }),
    )
    const sync = useSyncStore()
    await sync.init('review-investment-operation')
    initial = false
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(sync.revision).toBe(1))
    await vi.waitFor(() => expect(sync.syncStatus).toBe('idle'))

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      symbol: 'VWCE',
      side: 'buy',
      units: 10,
      unitPrice: 120.5,
      fee: 1.2,
      declared: true,
    })
  })
})

describe('una visita de vuelta', () => {
  const ACCOUNT_CHANGE = {
    entityType: 'account',
    entityId: REMOTE_ACCOUNT.id,
    changeType: 'create',
    payload: JSON.stringify(REMOTE_ACCOUNT),
  }

  /** Otra carga de la página: un store nuevo sobre el almacenamiento que dejó el anterior. */
  async function nextPage(): Promise<ReturnType<typeof useSyncStore>> {
    await useSyncStore().dispose()
    setActivePinia(createTestPinia())
    return useSyncStore()
  }

  function withEtag(body: unknown, etag: string): Response {
    const response = json(body)
    response.headers.set('ETag', etag)
    return response
  }

  beforeEach(() => {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('localStorage', memoryStorage())
    setActivePinia(createTestPinia())
  })
  afterEach(async () => {
    await useSyncStore().dispose()
    vi.unstubAllGlobals()
  })

  it('enseña los datos de este dispositivo sin esperar al servidor', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/bootstrap'
          ? withEtag({ ...EMPTY, accounts: [REMOTE_ACCOUNT] }, '"a"')
          : json({ revision: 0, changes: [] }),
      ),
    )
    await useSyncStore().init('returning-local-first')

    let answer: (response: Response) => void = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    )
    const sync = await nextPage()
    let started: Promise<void> | undefined
    await new Promise<void>((resolve) => {
      started = sync.init('returning-local-first', { onReadable: resolve })
    })

    expect(useFinancialStateStore().accounts.map(({ name }) => name)).toEqual(['Cuenta remota'])
    expect(sync.startupPending).toBe(true)

    await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
    answer(new Response(null, { status: 304 }))
    await started
    expect(sync.startupPending).toBe(false)
    expect(sync.syncStatus).toBe('idle')
    expect(useFinancialStateStore().accounts).toHaveLength(1)
  })

  it('aprovecha la petición que hizo la página, pero nunca un 304 sobre otra copia', async () => {
    const asked = vi.fn(async (url: string) =>
      url === '/api/bootstrap'
        ? withEtag({ ...EMPTY, accounts: [REMOTE_ACCOUNT] }, '"a"')
        : json({ revision: 0, changes: [] }),
    )
    vi.stubGlobal('fetch', asked)
    const bootstraps = () => asked.mock.calls.filter(([url]) => url === '/api/bootstrap').length
    const early = (etag: string | null, response: Response) => {
      window.__financeBootstrap = {
        userId: 'returning-early',
        etag,
        startedAt: performance.now(),
        response: Promise.resolve(response),
      }
    }

    early(null, withEtag({ ...EMPTY, accounts: [REMOTE_ACCOUNT] }, '"a"'))
    await useSyncStore().init('returning-early')
    expect(useFinancialStateStore().accounts).toHaveLength(1)
    expect(bootstraps()).toBe(0)

    // Otra pestaña cambió la copia después de que esta página preguntara.
    early('"otra"', new Response(null, { status: 304 }))
    await (await nextPage()).init('returning-early')
    expect(bootstraps()).toBe(1)
  })

  it('un precio recordado en otra divisa vuelve con su cambio, señalado como atrasado', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/bootstrap' ? json(EMPTY) : json({ revision: 0, changes: [] }),
      ),
    )
    rememberRates('returning-rates', {
      'USD/EUR': { rate: 0.9, date: '2026-05-04', stale: false },
    })
    const market = useMarketStore()

    await useSyncStore().init('returning-rates')

    expect(market.fxRates).toEqual({ 'USD/EUR': { rate: 0.9, date: '2026-05-04', stale: true } })
  })

  it('un repintado no deshace un ajuste que aún va camino de la cola', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/bootstrap' ? json(EMPTY) : json({ revision: 0, changes: [] }),
      ),
    )
    const sync = useSyncStore()
    await sync.init('returning-unqueued-setting')
    const financial = useFinancialStateStore()
    financial.commitState((draft) => {
      draft.onboardingStep = 2
    })
    let queued!: () => void
    const saving = sync.queueShownSettings(
      { onboardingStep: 2 },
      Effect.promise(() => new Promise<void>((resolve) => (queued = resolve))),
    )

    await sync.runEffect(sync.renderReadModelEffect())
    expect(financial.state.onboardingStep).toBe(2)

    // Ya en la cola manda ella: aquí está vacía, así que vuelve el valor del servidor.
    queued()
    await saving
    await sync.runEffect(sync.renderReadModelEffect())
    expect(financial.state.onboardingStep).toBe(0)
  })

  it('no da por buena con un ETag viejo una copia que ya recibió cambios', async () => {
    let changes: unknown[] = []
    const sent: Array<string | undefined> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: { headers?: Record<string, string> }) => {
        if (url !== '/api/bootstrap') return json({ revision: changes.length, changes })
        sent.push(new Headers(init?.headers).get('If-None-Match') ?? undefined)
        return withEtag(EMPTY, '"vacio"')
      }),
    )
    const sync = useSyncStore()
    await sync.init('returning-folded-change')
    changes = [ACCOUNT_CHANGE]
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(sync.revision).toBe(1))
    await vi.waitFor(() => expect(sync.syncStatus).toBe('idle'))

    await sync.syncNow({ full: true })

    // Con aquel ETag, un 304 confirmaría una copia que ya no es la del servidor.
    expect(sent).toEqual([undefined, undefined])
  })

  it('el cambio propio que devuelve el servidor solo avanza el cursor, también en disco', async () => {
    const edited = { ...REMOTE_ACCOUNT, name: 'Nómina', version: 2 }
    let sent = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/bootstrap') return json({ ...EMPTY, accounts: [REMOTE_ACCOUNT] })
        if (url === '/api/sync') {
          sent = true
          const [{ commandId }] = JSON.parse(String(init?.body)).commands
          return json({
            results: [{ commandId, status: 'applied', entityId: edited.id, entity: edited }],
            revision: 1,
            halted: false,
          })
        }
        const own = { ...ACCOUNT_CHANGE, changeType: 'update', payload: JSON.stringify(edited) }
        return json(sent ? { revision: 1, changes: [own] } : { revision: 0, changes: [] })
      }),
    )
    const sync = useSyncStore()
    const financial = useFinancialStateStore()
    await sync.init('returning-own-change')
    await enqueueCommand(sync, {
      action: 'update',
      entityType: 'account',
      entityId: edited.id,
      baseVersion: 1,
      patch: { name: 'Nómina' },
    })
    await vi.waitFor(() => expect(sync.pendingCount).toBe(0))
    await vi.waitFor(() => expect(financial.accounts[0]).toMatchObject({ version: 2 }))
    const confirmed = financial.state

    await sync.syncNow()

    expect(sync.revision).toBe(1)
    expect(financial.state).toBe(confirmed)

    // Sin red: lo que se ve y el cursor salen del disco.
    vi.stubGlobal('navigator', { onLine: false })
    const reopened = await nextPage()
    await reopened.init('returning-own-change')
    expect(useFinancialStateStore().accounts).toMatchObject([{ name: 'Nómina', version: 2 }])
    expect(reopened.revision).toBe(1)
  })

  it('valora con el último precio visto solo mientras la fuente sea la misma', async () => {
    const instrument = {
      id: 'instrument-1',
      type: 'etf',
      symbol: 'VWCE',
      market: 'XETRA',
      currency: 'EUR',
      provider: 'yahoo',
      quoteSymbol: 'VWCE.DE',
    } as const
    const link = { id: 'link-1', instrumentId: instrument.id, version: 1 }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/bootstrap'
          ? json({
              ...EMPTY,
              instruments: [{ ...instrument, assetClass: instrument.type, userInstrument: link }],
              userInstruments: [link],
            })
          : json({ revision: 0, changes: [] }),
      ),
    )
    const quote = {
      instrumentId: instrument.id,
      price: 130,
      currency: 'EUR',
      timestamp: '2026-05-04T10:00:00.000Z',
      fetchedAt: '2026-05-04T10:00:00.000Z',
      dataType: 'delayed',
      source: 'yahoo',
      status: 'fresh',
      isStale: false,
      previousClose: null,
      changePercent: null,
    } as const
    const remember = (source: string) =>
      rememberQuotes('returning-quotes', { [instrument.id]: { source, quote } })

    remember(quoteSourceKey({ ...instrument, quoteSymbol: 'OTRO.DE' }))
    await useSyncStore().init('returning-quotes')
    expect(useFinancialStateStore().instruments).toHaveLength(1)
    expect(useFinancialStateStore().quotes).toEqual({})

    remember(quoteSourceKey(instrument))
    await (await nextPage()).init('returning-quotes')
    expect(useFinancialStateStore().quotes[instrument.id]?.price).toBe(130)
  })
})
