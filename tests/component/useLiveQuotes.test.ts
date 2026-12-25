import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { Effect } from 'effect'

import { defineComponent } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useLiveQuotes } from '../../src/composables/useLiveQuotes'
import { useToday } from '../../src/composables/useToday'
import { fetchExchangeRates, fetchMarketQuotes } from '../../src/services/market-api'
import { ApiClientError } from '../../src/lib/client/api-error'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useMarketStore } from '../../src/stores/market'
import { useSyncStore } from '../../src/stores/sync'
import type { Quote } from '../../src/scripts/types'

vi.mock('../../src/services/market-api', () => ({
  fetchMarketQuotes: vi.fn(),
  fetchExchangeRates: vi.fn(),
}))

let pinia: Pinia

const quoteIn = (currency: string, price: number): Quote => ({
  instrumentId: 'vwce',
  price,
  currency,
  timestamp: '2026-10-18T12:00:00.000Z',
  fetchedAt: '2026-10-18T12:00:00.000Z',
  dataType: 'unknown',
  source: 'yahoo',
  status: 'fresh',
  isStale: false,
  previousClose: null,
  changePercent: null,
})

const QuoteView = defineComponent({
  setup() {
    useLiveQuotes()
    return () => null
  },
})

describe('actualización automática de cotizaciones', () => {
  const views: VueWrapper[] = []

  beforeEach(() => {
    // The page's clock starts once and never stops: out of the timers counted here.
    useToday()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-18T12:00:00Z'))
    pinia = createPinia()
    setActivePinia(pinia)
    vi.mocked(fetchMarketQuotes).mockReturnValue(Effect.succeed({}))
    vi.mocked(fetchExchangeRates).mockReturnValue(Effect.succeed({}))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    useFinancialStateStore().commitState((state) => {
      state.instruments = [
        {
          id: 'vwce',
          type: 'etf',
          symbol: 'VWCE.DE',
          market: '',
          currency: 'EUR',
          provider: 'yahoo',
          active: true,
        },
      ]
    })
  })

  afterEach(() => {
    views.splice(0).forEach((view) => view.unmount())
    vi.useRealTimers()
  })

  it('refresca cada cinco minutos y deduplica las vistas montadas', async () => {
    views.push(
      mount(QuoteView, { global: { plugins: [pinia] } }),
      mount(QuoteView, { global: { plugins: [pinia] } }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(2)

    views.splice(0).forEach((view) => view.unmount())
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pausa en segundo plano y actualiza al volver a la pestaña', async () => {
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(0)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(1)

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(2)
  })

  it('no consulta el proveedor cuando no hay conexión', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchMarketQuotes).not.toHaveBeenCalled()
  })

  it('no consulta el proveedor con la sesión caducada', async () => {
    useSyncStore().sessionExpired = true
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchMarketQuotes).not.toHaveBeenCalled()
  })

  it('conserva el símbolo visible y descarta la respuesta del ticker anterior al cambiar la consulta', async () => {
    let finishOld!: (value: Record<string, Quote>) => void
    vi.mocked(fetchMarketQuotes)
      .mockReturnValueOnce(
        Effect.promise(
          () =>
            new Promise((resolve) => {
              finishOld = resolve
            }),
        ),
      )
      .mockReturnValueOnce(
        Effect.succeed({
          vwce: quoteIn('EUR', 125),
        }),
      )
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    const state = useFinancialStateStore()
    state.commitState((draft) => {
      draft.instruments[0].quoteSymbol = 'VWCE.MI'
    })
    await vi.advanceTimersByTimeAsync(0)
    finishOld({
      vwce: quoteIn('USD', 99),
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(2)
    expect(state.instruments[0].symbol).toBe('VWCE.DE')
    expect(useMarketStore().quotes.vwce).toMatchObject({ price: 125, currency: 'EUR' })
  })

  it('pide el tipo de la divisa en que llega la cotización y, si luego falla, conserva el último como atrasado', async () => {
    vi.mocked(fetchMarketQuotes).mockReturnValue(Effect.succeed({ vwce: quoteIn('USD', 100) }))
    vi.mocked(fetchExchangeRates).mockReturnValueOnce(
      Effect.succeed({ 'USD/EUR': { rate: 0.9, date: '2026-10-18', stale: false } }),
    )
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchExchangeRates).toHaveBeenLastCalledWith(['USD'], 'EUR')
    expect(useMarketStore().fxRates['USD/EUR']).toMatchObject({ rate: 0.9, stale: false })

    vi.mocked(fetchExchangeRates).mockReturnValue(
      Effect.fail(
        new ApiClientError('offline', { endpoint: '/api/market', fallbackMessage: 'sin red' }),
      ),
    )
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(useMarketStore().fxRates['USD/EUR']).toEqual({
      rate: 0.9,
      date: '2026-10-18',
      stale: true,
    })
  })

  it('al aparecer un precio en otra divisa pide su tipo una sola vez, sin esperar a la siguiente ronda', async () => {
    views.push(
      mount(QuoteView, { global: { plugins: [pinia] } }),
      mount(QuoteView, { global: { plugins: [pinia] } }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchExchangeRates).not.toHaveBeenCalled()

    useFinancialStateStore().commitState((draft) => {
      draft.quotes = { vwce: quoteIn('GBP', 100) }
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchExchangeRates).toHaveBeenCalledTimes(1)
    expect(fetchExchangeRates).toHaveBeenCalledWith(['GBP'], 'EUR')
  })

  const offline = () =>
    Effect.fail(
      new ApiClientError('offline', { endpoint: '/api/market', fallbackMessage: 'sin red' }),
    )

  it('si fallan las cotizaciones, pide igualmente el tipo del precio que ya se conoce', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.quotes = { vwce: quoteIn('USD', 100) }
    })
    vi.mocked(fetchMarketQuotes).mockReturnValue(offline())
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchExchangeRates).toHaveBeenCalledWith(['USD'], 'EUR')
    expect(useMarketStore().errorMessage).not.toBeNull()
  })

  it('un par que faltaba antes de montar se pide aunque las cotizaciones sean recientes', async () => {
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(0)
    views.splice(0).forEach((view) => view.unmount())
    useFinancialStateStore().commitState((draft) => {
      draft.quotes = { vwce: quoteIn('USD', 100) }
    })

    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMarketQuotes).toHaveBeenCalledTimes(1)
    expect(fetchExchangeRates).toHaveBeenCalledTimes(1)
  })

  it('una divisa sin tipo no se vuelve a pedir hasta la siguiente ronda, y una mal escrita nunca', async () => {
    const rates = { 'GBP/EUR': { rate: 1.2, date: '2026-10-18', stale: false } }
    vi.mocked(fetchExchangeRates).mockReturnValue(Effect.succeed(rates))
    views.push(mount(QuoteView, { global: { plugins: [pinia] } }))
    await vi.advanceTimersByTimeAsync(0)

    useFinancialStateStore().commitState((draft) => {
      const [vwce] = draft.instruments
      draft.instruments = ['a', 'b', 'c'].map((id) => ({ ...vwce, id, symbol: id }))
      draft.quotes = { a: quoteIn('GBP', 1), b: quoteIn('XTS', 1), c: quoteIn('€', 1) }
    })
    await vi.advanceTimersByTimeAsync(0)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(fetchExchangeRates).mock.calls).toEqual([[['GBP', 'XTS'], 'EUR']])

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(fetchExchangeRates).toHaveBeenCalledTimes(2)
  })
})
