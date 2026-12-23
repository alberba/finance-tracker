import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const yahoo = vi.hoisted(() => ({ quote: vi.fn(), chart: vi.fn() }))
vi.mock('../../../../src/lib/server/yahoo-finance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/lib/server/yahoo-finance')>()),
  yahooFinance: yahoo,
}))

import { clearExchangeRateCache } from '../../../../src/lib/server/exchange-rates'
import { GET as getCloses } from '../../../../src/pages/api/market/closes'
import { GET as getRates } from '../../../../src/pages/api/market/exchange-rates'
import { createTestDb, type TestDatabase } from '../setup'

const PRINCIPAL = { userId: 'u', email: 'u@example.com', provider: 'better-auth', subject: 's' }

let testDb: TestDatabase
const ecb = vi.fn<typeof fetch>()

/** El fichero del BCE: unidades de cada divisa por euro, un bloque por día. */
const ecbXml = (days: Record<string, Record<string, number>>) =>
  new Response(
    Object.entries(days)
      .map(
        ([day, rates]) =>
          `<Cube time='${day}'>${Object.entries(rates)
            .map(([currency, rate]) => `<Cube currency='${currency}' rate='${rate}'/>`)
            .join('')}</Cube>`,
      )
      .join(''),
  )

const yahooQuote = (price: number, time: string) => ({
  regularMarketPrice: price,
  regularMarketTime: new Date(time),
})
const bar = (iso: string, close: number) => ({ date: new Date(iso), close })

function get(handler: typeof getRates, path: string): Promise<Response> {
  return handler({
    url: new URL(`https://app.example.com/api/market/${path}`),
    locals: { principal: PRINCIPAL, runtimeEnv: { db: testDb.db } },
  } as unknown as Parameters<typeof getRates>[0]) as Promise<Response>
}

const currentRates = async (query: string) =>
  ((await (await get(getRates, `exchange-rates?${query}`)).json()) as { rates: unknown }).rates

const at = (iso: string) => vi.setSystemTime(new Date(iso))

beforeEach(() => {
  testDb = createTestDb()
  clearExchangeRateCache()
  vi.useFakeTimers({ toFake: ['Date'] })
  at('2026-12-23T10:00:00Z')
  vi.stubGlobal('fetch', ecb)
  ecb.mockReset().mockRejectedValue(new Error('sin red'))
  yahoo.quote.mockReset().mockRejectedValue(new Error('sin red'))
  yahoo.chart.mockReset().mockRejectedValue(new Error('sin red'))
})

afterEach(() => {
  testDb.close()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('GET /api/market/exchange-rates', () => {
  it('da el tipo en vivo de Yahoo y lo reutiliza de memoria', async () => {
    yahoo.quote.mockResolvedValue(yahooQuote(0.9368, '2026-12-23T09:59:00Z'))

    const expected = { 'USD/EUR': { rate: 0.9368, date: '2026-12-23', stale: false } }
    expect(await currentRates('from=USD&to=EUR')).toEqual(expected)
    expect(await currentRates('from=USD&to=EUR')).toEqual(expected)
    expect(yahoo.quote).toHaveBeenCalledTimes(1)
  })

  it('cruza por el euro cuando la moneda base es otra', async () => {
    yahoo.quote.mockImplementation(async (ticker: string) =>
      yahooQuote(ticker === 'GBPEUR=X' ? 1.2 : 0.8, '2026-12-23T09:59:00Z'),
    )

    expect(await currentRates('from=GBP,EUR&to=USD')).toEqual({
      'GBP/USD': { rate: expect.closeTo(1.5, 10), date: '2026-12-23', stale: false },
      'EUR/USD': { rate: 1.25, date: '2026-12-23', stale: false },
    })
  })

  it('si falla Yahoo usa el del BCE, invertido y con su fecha', async () => {
    ecb.mockResolvedValue(ecbXml({ '2026-12-22': { USD: 1.25, GBP: 0.8 } }))

    expect(await currentRates('from=USD&to=EUR')).toEqual({
      'USD/EUR': { rate: 0.8, date: '2026-12-22', stale: false },
    })
  })

  it('si fallan los dos usa el último guardado, marcado como atrasado, también tras reiniciar', async () => {
    yahoo.quote.mockResolvedValueOnce(yahooQuote(0.9368, '2026-12-23T09:59:00Z'))
    await currentRates('from=USD&to=EUR')

    clearExchangeRateCache()
    at('2026-12-26T10:00:00Z')

    expect(await currentRates('from=USD&to=EUR')).toEqual({
      'USD/EUR': { rate: 0.9368, date: '2026-12-23', stale: true },
    })
  })

  it('sin ningún tipo deja fuera el par en vez de inventar un 1', async () => {
    expect(await currentRates('from=USD&to=EUR')).toEqual({})
  })

  it.each(['from=USD', 'from=&to=EUR', 'from=dolar&to=EUR'])(
    'rechaza %s con 400',
    async (query) => {
      expect((await get(getRates, `exchange-rates?${query}`)).status).toBe(400)
    },
  )
})

describe('GET /api/market/closes de un valor en otra divisa', () => {
  /** Cierres de dic. 2025 a feb. 2026 en dólares; el año de cada test evita la caché de cierres. */
  const serveYahoo = (ticker: string, rates: ReturnType<typeof bar>[]) =>
    yahoo.chart.mockImplementation(async (symbol: string) =>
      symbol === ticker
        ? {
            meta: { currency: 'USD' },
            quotes: [
              bar('2025-12-01T05:00:00Z', 100),
              bar('2026-01-01T05:00:00Z', 110),
              bar('2026-02-01T05:00:00Z', 120),
            ],
          }
        : { meta: { currency: 'EUR' }, quotes: rates },
    )
  const closes = async (ticker: string) =>
    (
      await get(getCloses, `closes?symbol=${ticker}&type=stock&currency=USD&year=2026&base=EUR`)
    ).json() as Promise<{ rates: Array<number | null> }>
  const rateRequests = () =>
    yahoo.chart.mock.calls.filter(([symbol]) => symbol === 'USDEUR=X').length

  it('da a cada mes el tipo de su último día con mercado y al mes en curso el de hoy', async () => {
    at('2026-02-10T10:00:00Z')
    yahoo.quote.mockResolvedValue(yahooQuote(0.95, '2026-02-10T09:59:00Z'))
    // El 31 de enero de 2026 es sábado: vale el viernes 30.
    serveYahoo('AAA', [
      bar('2025-12-30T00:00:00Z', 0.7),
      bar('2025-12-31T00:00:00Z', 0.8),
      bar('2026-01-29T00:00:00Z', 0.85),
      bar('2026-01-30T00:00:00Z', 0.9),
    ])

    expect(await closes('AAA')).toEqual({
      closes: [100, 110, 120],
      currency: 'USD',
      rates: [0.8, 0.9, 0.95],
    })
  })

  it('un tipo de un día cerrado no se vuelve a pedir, pero el visto durante el día sí se cierra', async () => {
    // El 31 de enero, un tipo de media sesión queda guardado como el último visto.
    at('2026-01-31T10:00:00Z')
    yahoo.quote.mockResolvedValue(yahooQuote(0.5, '2026-01-30T22:00:00Z'))
    await currentRates('from=USD&to=EUR')

    at('2026-03-10T10:00:00Z')
    serveYahoo('BBB', [
      bar('2025-12-31T00:00:00Z', 0.8),
      bar('2026-01-30T00:00:00Z', 0.9),
      bar('2026-02-27T00:00:00Z', 0.95),
    ])
    expect((await closes('BBB')).rates).toEqual([0.8, 0.9, 0.95])
    expect((await closes('BBB')).rates).toEqual([0.8, 0.9, 0.95])
    expect(rateRequests()).toBe(1)
  })

  it('un mes sin tipo en ninguna fuente queda en null y no se guarda en caché una hora', async () => {
    at('2026-03-10T10:00:00Z')
    serveYahoo('CCC', [bar('2025-12-31T00:00:00Z', 0.8), bar('2026-01-30T00:00:00Z', 0.9)])

    const response = await get(getCloses, 'closes?symbol=CCC&type=stock&year=2026&base=EUR')
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=30')
    expect((await response.json()).rates).toEqual([0.8, 0.9, null])
  })
})
