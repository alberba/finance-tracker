import 'fake-indexeddb/auto'
import { setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTestPinia } from '../../helpers/pinia'
import { memoryStorage } from '../../helpers/memory-storage'

const USER_ID = 'logout-other-tab'
const EMPTY_BOOTSTRAP = {
  revision: 1,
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

afterEach(() => vi.unstubAllGlobals())

/** A tab has its own copy of the app: two of them only share the browser's storage. */
async function openTab() {
  vi.resetModules()
  setActivePinia(createTestPinia())
  const { useSyncStore } = await import('../../../src/stores/sync')
  const { useMarketStore } = await import('../../../src/stores/market')
  const sync = useSyncStore()
  const market = useMarketStore()
  await sync.init(USER_ID)
  return { sync, market }
}

it('al cerrar sesión en una pestaña, los precios que esperaba otra ya no se guardan', async () => {
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('localStorage', memoryStorage())
  let answerQuotes: (answer: Response) => void
  const quotesAsked = vi.fn(() => new Promise<Response>((resolve) => (answerQuotes = resolve)))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/bootstrap') return Response.json(EMPTY_BOOTSTRAP)
      if (url === '/api/market/quotes') return quotesAsked()
      if (url.startsWith('/api/changes')) return Response.json({ revision: 1, changes: [] })
      throw new TypeError('sin red')
    }),
  )
  const leaving = await openTab()
  const other = await openTab()
  await other.market.addInstrument({
    type: 'etf',
    symbol: 'VWCE',
    market: '',
    currency: 'EUR',
    provider: 'yahoo',
  })
  const [{ id }] = other.market.instruments
  const refreshed = other.market.refreshQuotes(true)
  await vi.waitFor(() => expect(quotesAsked).toHaveBeenCalled())

  await leaving.sync.logout({ discardPending: true })
  answerQuotes!(
    Response.json({
      quotes: {
        [id]: {
          instrumentId: id,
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
        },
      },
    }),
  )
  expect(await refreshed).toBe(true)
  expect(other.market.quotes[id]).toMatchObject({ price: 130 })

  expect(Object.keys(localStorage)).toEqual([])
  await other.sync.dispose()
})

describe('la nota de la copia descargada', () => {
  const NOTE = `finance-bootstrap:${USER_ID}`
  let releaseDownload: (() => void) | null

  /** Two open tabs, and the second one waiting for a new download. */
  async function twoTabs() {
    vi.stubGlobal('navigator', { onLine: true })
    vi.stubGlobal('localStorage', memoryStorage())
    releaseDownload = null
    let held: Promise<void> | null = null
    let revision = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/bootstrap') {
          await held
          revision += 1
          return Response.json(
            { ...EMPTY_BOOTSTRAP, revision },
            { headers: { ETag: `"${revision}"` } },
          )
        }
        if (url.startsWith('/api/changes')) return Response.json({ revision, changes: [] })
        throw new TypeError('sin red')
      }),
    )
    const leaving = await openTab()
    const other = await openTab()
    expect(localStorage.getItem(NOTE)).toBe('"2"')
    held = new Promise((resolve) => (releaseDownload = resolve))
    return { leaving, other }
  }

  it('no vuelve si la otra pestaña la guardaba mientras se cerraba la sesión', async () => {
    const { leaving, other } = await twoTabs()
    let left: Promise<void> | undefined
    const { put } = IDBObjectStore.prototype
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      ...row
    ) {
      left ??= leaving.sync.logout({ discardPending: true })
      return put.apply(this, row)
    })

    const downloaded = other.sync.syncNow({ full: true })
    releaseDownload!()
    await downloaded
    await left

    expect(left).toBeDefined()
    expect(Object.keys(localStorage)).toEqual([])
    await other.sync.dispose()
  })

  it('se borra si la otra pestaña la escribió justo antes de enterarse', async () => {
    const { leaving, other } = await twoTabs()
    const { deleteDatabase } = IDBFactory.prototype
    vi.spyOn(IDBFactory.prototype, 'deleteDatabase').mockImplementationOnce(function (
      this: IDBFactory,
      name,
    ) {
      localStorage.setItem(NOTE, '"3"')
      return deleteDatabase.call(this, name)
    })

    await leaving.sync.logout({ discardPending: true })

    expect(Object.keys(localStorage)).toEqual([])
    await other.sync.dispose()
  })
})
