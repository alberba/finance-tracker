import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { quoteMock } = vi.hoisted(() => ({ quoteMock: vi.fn() }))
vi.mock('../../src/lib/server/yahoo-finance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/server/yahoo-finance')>()),
  yahooFinance: { quote: quoteMock },
}))

import { Effect } from 'effect'
import {
  loadMarketQuote,
  type MarketDataEnv,
  type MarketQuoteRequest,
} from '../../src/lib/server/market-data'
import { Http } from '../../src/lib/server/http'
import { YahooFinanceHttpError } from '../../src/lib/server/yahoo-finance'
import type { Instrument, Quote } from '../../src/scripts/types'
import { stalledFetch } from '../helpers/stalled-fetch'

const loadQuote = (
  request: MarketQuoteRequest,
  env: MarketDataEnv,
  request_ = fetch as typeof fetch,
): Promise<Quote> =>
  Effect.runPromise(
    Effect.provideService(loadMarketQuote(request, env), Http, { request: request_ }),
  )

const instrument: Instrument = {
  id: 'asset-vwce',
  type: 'etf',
  symbol: 'VWCE',
  market: 'XETRA',
  currency: 'EUR',
  provider: 'yahoo',
  active: true,
}

describe('adaptador de mercado server-side', () => {
  beforeEach(() => {
    quoteMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('un fondo que Yahoo no cotiza toma su último valor liquidativo de Morningstar', async () => {
    quoteMock.mockResolvedValue(undefined)
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          TimeSeries: {
            Security: [
              {
                HistoryDetail: [
                  { EndDate: '2026-11-26', Value: '62.3372' },
                  { EndDate: '2026-11-27', Value: '63.4458' },
                ],
              },
            ],
          },
        }),
        { status: 200 },
      ),
    )
    const fund: Instrument = {
      ...instrument,
      id: 'vanguard-global',
      type: 'fund',
      symbol: 'IE00B03HD191',
    }
    const quote = await loadQuote({ instrument: fund }, {}, fetchMock)
    expect(quote).toMatchObject({
      instrumentId: 'vanguard-global',
      price: 63.4458,
      currency: 'EUR',
      previousClose: 62.3372,
      changePercent: 1.78,
      timestamp: '2026-11-27T00:00:00.000Z',
      source: 'morningstar',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringMatching(/lt\.morningstar\.com.*id=IE00B03HD191.*idtype=ISIN/),
      expect.anything(),
    )
  })

  it('devuelve el último valor válido como stale cuando falla el proveedor', async () => {
    const fallback: Quote = {
      instrumentId: instrument.id,
      price: 120,
      currency: 'EUR',
      timestamp: '2026-07-09T10:00:00Z',
      fetchedAt: '2026-07-09T10:00:00Z',
      dataType: 'unknown',
      source: 'twelve-data',
      status: 'fresh',
      isStale: false,
      previousClose: 119,
      changePercent: 0.84,
    }
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('timeout'))
    const quote = await loadQuote(
      { instrument: { ...instrument, id: 'asset-vwce-fallback', symbol: 'FALLBACK' }, fallback },
      {},
      fetchMock,
    )
    expect(quote).toMatchObject({
      price: 120,
      status: 'stale',
      isStale: true,
      isFallback: true,
    })
  })

  it('usa la autenticación Demo de CoinGecko y resuelve BTC como bitcoin', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          bitcoin: { eur: 55_000, eur_24h_change: 1.5 },
        }),
        { status: 200 },
      ),
    )
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'crypto-btc',
          type: 'crypto',
          symbol: 'BTC',
          market: '',
          provider: 'coingecko',
        },
      },
      { COINGECKO_API_KEY: 'demo-secret', COINGECKO_API_PLAN: 'demo' },
      fetchMock,
    )
    expect(quote).toMatchObject({
      price: 55_000,
      currency: 'EUR',
      source: 'coingecko',
      changePercent: 1.5,
    })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('ids=bitcoin'),
      expect.objectContaining({ headers: { 'x-cg-demo-api-key': 'demo-secret' } }),
    )
  })

  it.each(['BTC', 'BTC-EUR'])(
    'consulta Bitcoin en euros para el símbolo cripto %s',
    async (symbol) => {
      quoteMock.mockImplementation(async (ticker: string) => ({
        symbol: ticker,
        quoteType: ticker === 'BTC' ? 'ETF' : 'CRYPTOCURRENCY',
        currency: ticker === 'BTC' ? 'USD' : 'EUR',
        regularMarketPrice: ticker === 'BTC' ? 36.03 : 73_000,
        regularMarketTime: new Date(),
      }))
      const quote = await loadQuote(
        {
          instrument: {
            ...instrument,
            id: `bitcoin-pair-${symbol}`,
            type: 'crypto',
            symbol,
            currency: 'EUR',
            provider: 'yahoo',
            market: '',
          },
        },
        {},
      )
      expect(quoteMock).toHaveBeenCalledWith('BTC-EUR')
      expect(quote).toMatchObject({ price: 73_000, currency: 'EUR', status: 'fresh' })
    },
  )

  it('consulta el ticker independiente del símbolo visible e invalida su caché al cambiarlo', async () => {
    quoteMock.mockImplementation(async (symbol: string) => ({
      quoteType: 'CRYPTOCURRENCY',
      currency: symbol.endsWith('EUR') ? 'EUR' : 'USD',
      regularMarketPrice: symbol.endsWith('EUR') ? 73_000 : 80_000,
      regularMarketTime: new Date(),
    }))
    const visible: Instrument = {
      ...instrument,
      id: 'independent-btc-ticker',
      type: 'crypto',
      symbol: 'BTC',
      quoteSymbol: 'BTC-EUR',
      provider: 'yahoo',
    }
    expect(await loadQuote({ instrument: visible }, {})).toMatchObject({
      currency: 'EUR',
      price: 73_000,
    })
    expect(
      await loadQuote({ instrument: { ...visible, quoteSymbol: 'BTC-USD' } }, {}),
    ).toMatchObject({ currency: 'USD', price: 80_000 })
    expect(quoteMock.mock.calls.map(([symbol]) => symbol)).toEqual(['BTC-EUR', 'BTC-USD'])
    expect(visible.symbol).toBe('BTC')
  })

  it('no acepta un ETF como cotización de una criptomoneda', async () => {
    quoteMock.mockResolvedValue({
      quoteType: 'ETF',
      currency: 'USD',
      regularMarketPrice: 36.03,
      regularMarketTime: new Date(),
    })
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'crypto-wrong-asset-class',
          type: 'crypto',
          symbol: 'BTC-EUR',
          provider: 'yahoo',
        },
      },
      {},
    )
    expect(quote.status).toBe('unavailable')
  })

  it('normaliza la cotización de Yahoo Finance para AGED.MI sin API key', async () => {
    quoteMock.mockResolvedValue({
      currency: 'EUR',
      regularMarketPrice: 9.276,
      regularMarketTime: new Date(),
      regularMarketPreviousClose: 9.312,
    })

    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'aged-mi',
          symbol: 'AGED.MI',
          market: '',
          provider: 'yahoo',
        },
      },
      {},
    )

    expect(quote).toMatchObject({
      instrumentId: 'aged-mi',
      price: 9.276,
      currency: 'EUR',
      source: 'yahoo',
      previousClose: 9.312,
      status: 'fresh',
    })
    expect(quoteMock).toHaveBeenCalledWith('AGED.MI')
  })

  it('usa Yahoo por defecto sin credenciales', async () => {
    quoteMock.mockResolvedValue({
      regularMarketPrice: 10,
      regularMarketTime: new Date(),
      currency: 'EUR',
    })
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'default-yahoo',
          provider: '',
          symbol: 'VWCE.DE',
        },
      },
      {},
    )
    expect(quote).toMatchObject({ price: 10, source: 'yahoo', status: 'fresh' })
  })

  it('marca el retraso declarado por Yahoo aunque la fecha del dato sea reciente', async () => {
    quoteMock.mockResolvedValue({
      regularMarketPrice: 10,
      regularMarketTime: new Date(),
      exchangeDataDelayedBy: 15,
    })
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'yahoo-delayed',
          provider: 'yahoo',
        },
      },
      {},
    )
    expect(quote).toMatchObject({ price: 10, status: 'stale', isStale: true, dataType: 'delayed' })
  })

  it('rechaza un proveedor desconocido en lugar de cotizar desde otra fuente', async () => {
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'unknown-provider',
          provider: 'typo-provider',
        },
      },
      { MARKET_DATA_PROVIDER: 'typo-provider' },
    )
    expect(quote).toMatchObject({ status: 'unavailable', source: 'unavailable' })
  })

  it('usa la hora de mercado de Yahoo cuando la envía y registra la recuperación', async () => {
    const marketTime = new Date('2026-10-19T08:00:00Z')
    quoteMock.mockResolvedValue({
      regularMarketPrice: 10,
      regularMarketTime: marketTime,
      currency: 'EUR',
    })
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'yahoo-with-time',
          provider: 'yahoo',
        },
      },
      {},
    )
    expect(quote).toMatchObject({
      price: 10,
      timestamp: marketTime.toISOString(),
      source: 'yahoo',
      dataType: 'unknown',
    })
    expect(Date.parse(quote.fetchedAt)).not.toBeNaN()
  })

  it('usa la hora propia de CoinGecko en lugar de la hora local', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          bitcoin: { eur: 55_000, eur_24h_change: 1.5, last_updated_at: 1_760_000_000 },
        }),
        { status: 200 },
      ),
    )
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'crypto-btc-time',
          type: 'crypto',
          symbol: 'BTC',
          market: '',
          provider: 'coingecko',
        },
      },
      { COINGECKO_API_KEY: 'demo-secret', COINGECKO_API_PLAN: 'demo' },
      fetchMock,
    )
    expect(quote).toMatchObject({
      price: 55_000,
      timestamp: new Date(1_760_000_000_000).toISOString(),
      source: 'coingecko',
    })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('include_last_updated_at=true'),
      expect.anything(),
    )
  })

  it('no inventa una fecha actual si Yahoo no devuelve hora de mercado', async () => {
    quoteMock.mockResolvedValue({ regularMarketPrice: 10 })
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'yahoo-missing-time',
          provider: 'yahoo',
        },
      },
      {},
    )
    expect(quote).toMatchObject({ price: 10, status: 'stale' })
    expect(Date.parse(quote.timestamp)).not.toBeNaN()
    expect(Date.parse(quote.fetchedAt)).not.toBeNaN()
    expect(quote.dataType).toBe('unknown')
  })

  it('convierte las cotizaciones en peniques a libras sin multiplicar el valor por cien', async () => {
    quoteMock.mockResolvedValue({
      currency: 'GBp',
      regularMarketPrice: 2500,
      regularMarketPreviousClose: 2000,
      regularMarketTime: new Date(),
    })
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'yahoo-pence',
          provider: 'yahoo',
          symbol: 'VWRL.L',
        },
      },
      {},
    )
    expect(quote).toMatchObject({
      price: 25,
      previousClose: 20,
      currency: 'GBP',
      changePercent: 25,
    })
  })

  it('devuelve unavailable si Yahoo no encuentra el símbolo o no devuelve precio', async () => {
    quoteMock.mockResolvedValue(undefined)
    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'yahoo-not-found',
          provider: 'yahoo',
        },
      },
      {},
    )
    expect(quote).toMatchObject({ status: 'unavailable', source: 'unavailable' })
  })

  it('cotiza desde Yahoo un instrumento guardado con Twelve Data', async () => {
    quoteMock.mockResolvedValue({
      currency: 'EUR',
      regularMarketPrice: 9.276,
      regularMarketTime: new Date(),
    })
    const fetchMock = vi.fn<typeof fetch>()

    const quote = await loadQuote(
      {
        instrument: {
          ...instrument,
          id: 'aged-mi-twelve-data',
          symbol: 'AGED.MI',
          provider: 'twelve-data',
        },
      },
      {},
      fetchMock,
    )

    expect(quote).toMatchObject({ price: 9.276, source: 'yahoo' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('deduplica las cotizaciones iguales que llegan mientras hay una petición en vuelo', async () => {
    let resolveResponse: ((response: unknown) => void) | undefined
    const responsePromise = new Promise((resolve) => {
      resolveResponse = resolve
    })
    quoteMock.mockReturnValue(responsePromise)
    const request = {
      instrument: {
        ...instrument,
        id: 'in-flight-quote',
        symbol: 'INFLIGHT',
        provider: 'yahoo',
      },
    }

    const first = loadQuote(request, {})
    const second = loadQuote(request, {})

    await Promise.resolve()
    expect(quoteMock).toHaveBeenCalledTimes(1)
    resolveResponse?.({ currency: 'EUR', regularMarketPrice: 10, regularMarketTime: new Date() })

    await expect(Promise.all([first, second])).resolves.toEqual([
      expect.objectContaining({ price: 10 }),
      expect.objectContaining({ price: 10 }),
    ])
  })

  it('un instrumento que nunca tuvo precio sigue sin cotización cuando la fuente vuelve a fallar', async () => {
    quoteMock.mockRejectedValue(new YahooFinanceHttpError(404, null))
    const missing = { ...instrument, id: 'never-quoted', symbol: 'MALTICKER' }

    const first = await loadQuote({ instrument: missing }, {})
    const second = await loadQuote({ instrument: missing, fallback: first }, {})
    // Así quedaron guardadas las que un fallo anterior ya dio por retrasadas.
    const relabelled: Quote = { ...first, status: 'stale', isFallback: true }
    const third = await loadQuote({ instrument: missing, fallback: relabelled }, {})

    expect([first.status, second.status, third.status]).toEqual([
      'unavailable',
      'unavailable',
      'unavailable',
    ])
  })

  it('dos peticiones a la vez del mismo instrumento conservan cada una su último precio', async () => {
    quoteMock.mockRejectedValue(new YahooFinanceHttpError(503, null))
    const shared = { ...instrument, id: 'shared-failure', symbol: 'SHARED' }
    const known = (price: number): Quote => ({
      instrumentId: shared.id,
      price,
      currency: 'EUR',
      timestamp: '2026-07-09T10:00:00Z',
      fetchedAt: '2026-07-09T10:00:00Z',
      dataType: 'unknown',
      source: 'yahoo',
      status: 'fresh',
      isStale: false,
      previousClose: null,
      changePercent: null,
    })

    const quotes = await Promise.all([
      loadQuote({ instrument: shared }, {}),
      loadQuote({ instrument: shared, fallback: known(120) }, {}),
      loadQuote({ instrument: shared, fallback: known(130) }, {}),
    ])

    expect(quoteMock).toHaveBeenCalledTimes(1)
    expect(quotes.map(({ price, status }) => ({ price, status }))).toEqual([
      { price: 0, status: 'unavailable' },
      { price: 120, status: 'stale' },
      { price: 130, status: 'stale' },
    ])
  })

  it.each([
    {
      provider: 'coingecko',
      symbol: 'BTC',
      healthy: { bitcoin: { eur: 10 } },
    },
    {
      provider: 'morningstar',
      symbol: 'IE00B03HD191',
      healthy: {
        TimeSeries: {
          Security: [{ HistoryDetail: [{ EndDate: '2026-11-27', Value: '10' }] }],
        },
      },
    },
  ])(
    'una respuesta de $provider que se queda a medias no bloquea las peticiones siguientes',
    async ({ provider, symbol, healthy }) => {
      vi.useFakeTimers()
      const request = {
        instrument: { ...instrument, id: `stalled-${provider}`, market: '', provider, symbol },
      }
      const env = { COINGECKO_API_KEY: 'clave' }
      const settled = vi.fn()

      void loadQuote(request, env, stalledFetch).then(({ status }) => settled(status))
      await vi.advanceTimersByTimeAsync(5_000)

      expect(settled).toHaveBeenCalledWith('unavailable')
      const next = await loadQuote(request, env, async () => Response.json(healthy))
      expect(next.price).toBe(10)
    },
  )

  it('enfría la fuente después de un 429 para no repetir el golpe al proveedor', async () => {
    quoteMock.mockRejectedValue(new YahooFinanceHttpError(429, 60_000))
    const request = {
      instrument: {
        ...instrument,
        id: 'rate-limit-cooldown',
        symbol: 'COOLDOWN',
        provider: 'yahoo',
      },
    }

    await loadQuote(request, {})
    await loadQuote(request, {})

    expect(quoteMock).toHaveBeenCalledTimes(1)
  })
})
