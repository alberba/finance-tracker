import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const yahoo = vi.hoisted(() => ({ quote: vi.fn(), chart: vi.fn() }))
vi.mock('../../../../src/lib/server/yahoo-finance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/lib/server/yahoo-finance')>()),
  yahooFinance: yahoo,
}))

import { clearClosesCache } from '../../../../src/lib/server/benchmark-history'
import { clearExchangeRateCache } from '../../../../src/lib/server/exchange-rates'
import { GET as getBenchmark } from '../../../../src/pages/api/market/benchmark'
import { GET as getCloses } from '../../../../src/pages/api/market/closes'
import { GET as getRates } from '../../../../src/pages/api/market/exchange-rates'
import { GET as getOperationRate } from '../../../../src/pages/api/market/operation-rate'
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
  clearClosesCache()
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

  it('una divisa mal escrita no deja sin tipo a las demás ni llega a Yahoo o al BCE', async () => {
    yahoo.quote.mockResolvedValue(yahooQuote(0.9368, '2026-12-23T09:59:00Z'))

    expect(await currentRates(`from=${encodeURIComponent('€,EU,USD')}&to=EUR`)).toEqual({
      'USD/EUR': { rate: 0.9368, date: '2026-12-23', stale: false },
    })
    expect(yahoo.quote.mock.calls).toEqual([['USDEUR=X']])
    expect(ecb).not.toHaveBeenCalled()
  })

  it('las consultas simultáneas de una divisa son una sola, y un fallo no la deja bloqueada', async () => {
    await currentRates('from=EUR,GBP,CHF,JPY&to=USD')
    const dollarQuotes = () =>
      yahoo.quote.mock.calls.filter(([ticker]) => ticker === 'USDEUR=X').length
    expect(dollarQuotes()).toBe(1)

    yahoo.quote.mockResolvedValue(yahooQuote(0.8, '2026-12-23T09:59:00Z'))
    expect(await currentRates('from=EUR&to=USD')).toMatchObject({ 'EUR/USD': { rate: 1.25 } })
    expect(dollarQuotes()).toBe(2)
  })
})

describe('GET /api/market/operation-rate (#694)', () => {
  const intraday = (iso: string, open: number) => ({ date: new Date(iso), open, close: 9 })
  /** Yahoo con cada serie que tenga; la que falte falla, como una fecha demasiado antigua. */
  const serve = (series: Record<string, unknown[]>) =>
    yahoo.chart.mockImplementation(async (_: string, { interval }: { interval: string }) => {
      if (!series[interval]) throw new Error('sin datos')
      return { quotes: series[interval] }
    })
  const operationRate = async (query: string) =>
    (
      (await (await get(getOperationRate, `operation-rate?from=USD&to=EUR&${query}`)).json()) as {
        rate: unknown
      }
    ).rate

  it.each([
    ['1m', '2026-12-21'],
    ['5m', '2026-11-13'],
    ['1h', '2025-02-12'],
  ])('da el cambio más cercano a la hora, de la serie de %s para el %s', async (interval, day) => {
    serve({
      [interval]: [
        intraday(`${day}T15:00:00Z`, 0.91),
        intraday(`${day}T15:25:00Z`, 0.9368),
        intraday(`${day}T16:00:00Z`, 0.95),
      ],
    })

    expect(await operationRate(`day=${day}&at=${day}T15:30:00.000Z`)).toEqual({
      rate: 0.9368,
      date: day,
      stale: false,
    })
  })

  it.each([
    [
      'abierto, el más cercano aunque sea posterior',
      '2026-12-18',
      '2026-12-18T21:30:00.000Z',
      0.95,
    ],
    ['cerrado, el último anterior', '2026-12-18', '2026-12-18T22:20:00.000Z', 0.94],
    // Ya es lunes para quien la apunta desde más al este.
    ['a punto de abrir, el del viernes', '2026-12-21', '2026-12-20T21:30:00.000Z', 0.93],
  ])('con el mercado %s', async (_case, day, instant, rate) => {
    serve({
      '1m': [
        intraday('2026-12-18T21:20:00Z', 0.91),
        intraday('2026-12-18T21:32:00Z', 0.95),
        intraday('2026-12-18T21:59:00Z', 0.94),
        intraday('2026-12-20T22:00:00Z', 0.99),
      ],
      '1d': [bar('2026-12-18T00:00:00Z', 0.93), bar('2026-12-21T00:00:00Z', 0.98)],
    })

    expect(await operationRate(`day=${day}&at=${instant}`)).toMatchObject({ rate })
  })

  it('sin datos de esa hora usa el del día y, en fin de semana, el último anterior', async () => {
    serve({ '1d': [bar('2026-12-17T00:00:00Z', 0.92), bar('2026-12-18T00:00:00Z', 0.93)] })

    expect(await operationRate('day=2026-12-17&at=2026-12-17T15:30:00.000Z')).toMatchObject({
      rate: 0.92,
      date: '2026-12-17',
    })
    // Sábado 19.
    expect(await operationRate('day=2026-12-19&at=2026-12-19T15:30:00.000Z')).toMatchObject({
      rate: 0.93,
      date: '2026-12-18',
    })
  })

  it('una operación de ahora usa el cambio en vivo, aunque aquí ya sea el día siguiente', async () => {
    at('2026-12-22T23:30:00Z')
    yahoo.quote.mockResolvedValue(yahooQuote(0.9368, '2026-12-22T23:29:00Z'))

    expect(await operationRate('day=2026-12-23&at=2026-12-22T23:30:00.000Z')).toMatchObject({
      rate: 0.9368,
    })
  })

  it('no propone el último cambio conocido cuando nadie da el de la operación', async () => {
    yahoo.quote.mockResolvedValueOnce(yahooQuote(0.9368, '2026-12-23T09:59:00Z'))
    await currentRates('from=USD&to=EUR')
    clearExchangeRateCache()

    expect(await operationRate('day=2026-12-23&at=2026-12-23T10:00:00.000Z')).toBeNull()
  })
})

describe('GET /api/market/closes de un valor en otra divisa', () => {
  /** El último día laborable de un mes o, si no ha llegado, hoy. */
  const lastSession = (monthsSinceDecember: number) => {
    const day = new Date(Date.UTC(2025, 12 + monthsSinceDecember, 0, 14))
    while (day.getUTCDay() % 6 === 0) day.setUTCDate(day.getUTCDate() - 1)
    return new Date(Math.min(day.getTime(), Date.now()))
  }
  /** Cierres en dólares desde dic. 2025; el símbolo de cada test evita la caché de cierres. */
  const serveYahoo = (ticker: string, rates: ReturnType<typeof bar>[], months = 3) =>
    yahoo.chart.mockImplementation(async (symbol: string) =>
      symbol === ticker
        ? {
            meta: { currency: 'USD' },
            quotes: Array.from({ length: months }, (_, i) => ({
              date: lastSession(i),
              close: 100 + 10 * i,
            })),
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
    at('2026-07-10T10:00:00Z')
    yahoo.quote.mockResolvedValue(yahooQuote(0.95, '2026-07-10T09:59:00Z'))
    // El 31 de enero de 2026 es sábado: vale el viernes 30.
    // En verano la medianoche de Londres son las 23:00 UTC del día anterior: el
    // 30 de junio vale 0,87 y no el 0,5 del 1 de julio.
    serveYahoo(
      'AAA',
      [
        bar('2025-12-30T00:00:00Z', 0.7),
        bar('2025-12-31T00:00:00Z', 0.8),
        bar('2026-01-29T00:00:00Z', 0.85),
        bar('2026-01-30T00:00:00Z', 0.9),
        bar('2026-06-29T23:00:00Z', 0.87),
        bar('2026-06-30T23:00:00Z', 0.5),
      ],
      8,
    )

    expect(await closes('AAA')).toEqual({
      closes: [100, 110, 120, 130, 140, 150, 160, 170],
      currency: 'USD',
      lateCloses: [7],
      splitRatios: {},
      splits: [],
      rates: [0.8, 0.9, null, null, null, null, 0.87, 0.95],
      lateRates: [],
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

  it('un mes sin tipo queda en null y no se guarda en caché una hora; si el BCE lo tiene, se usa el suyo', async () => {
    at('2026-03-10T10:00:00Z')
    serveYahoo('CCC', [bar('2025-12-31T00:00:00Z', 0.8), bar('2026-01-30T00:00:00Z', 0.9)])

    const response = await get(getCloses, 'closes?symbol=CCC&type=stock&year=2026&base=EUR')
    expect(response.headers.get('Cache-Control')).toBe('private, max-age=30')
    expect((await response.json()).rates).toEqual([0.8, 0.9, null])

    ecb.mockResolvedValue(ecbXml({ '2026-03-02': { USD: 2 }, '2026-02-27': { USD: 1.25 } }))
    expect((await closes('CCC')).rates).toEqual([0.8, 0.9, 0.8])
  })

  it('un mes al que le falta el tipo de su último día sale atrasado y se vuelve a pedir', async () => {
    at('2026-03-10T10:00:00Z')
    const rates = [
      bar('2025-12-31T00:00:00Z', 0.8),
      bar('2026-01-30T00:00:00Z', 0.9),
      bar('2026-02-26T00:00:00Z', 0.94),
    ]
    serveYahoo('EEE', rates)
    expect(await closes('EEE')).toMatchObject({ rates: [0.8, 0.9, 0.94], lateRates: [2] })

    serveYahoo('EEE', [...rates, bar('2026-02-27T00:00:00Z', 0.95)])
    expect(await closes('EEE')).toMatchObject({ rates: [0.8, 0.9, 0.95], lateRates: [] })
  })

  it('señala el mes convertido con un tipo atrasado', async () => {
    at('2026-02-27T10:00:00Z')
    yahoo.quote.mockResolvedValue(yahooQuote(0.95, '2026-02-27T09:59:00Z'))
    await currentRates('from=USD&to=EUR')

    at('2026-03-10T10:00:00Z')
    serveYahoo('DDD', [])
    expect(await closes('DDD')).toMatchObject({ rates: [null, null, 0.95], lateRates: [2] })
  })
})

describe('GET /api/market/benchmark', () => {
  const benchmark = async (query: string) =>
    (await (await get(getBenchmark, `benchmark?id=sp-500&year=2026${query}`)).json()) as {
      closes: number[]
      daily: number[]
    }
  /** Yahoo's daily bars of the index and of the dollar. */
  const serve = (index: Record<string, number>, dollar: Record<string, number> = {}) =>
    yahoo.chart.mockImplementation(async (ticker: string) => ({
      quotes: Object.entries(ticker === 'USDEUR=X' ? dollar : index).map(([day, close]) =>
        bar(`${day}T08:00:00Z`, close),
      ),
    }))

  it('da los cierres del mes y el de cada día en una sola consulta; sin sesión, el anterior', async () => {
    at('2026-02-03T20:00:00Z')
    serve({ '2025-12-30': 100, '2026-01-02': 102, '2026-01-30': 110, '2026-02-03': 111 })

    const { closes, daily } = await benchmark('')

    expect(closes).toEqual([100, 110, 111])
    // 31 December, New Year's Day, Friday the 2nd and its weekend.
    expect(daily.slice(0, 5)).toEqual([100, 100, 102, 102, 102])
    expect(daily.slice(-5)).toEqual([110, 110, 110, 110, 111])
    expect(yahoo.chart).toHaveBeenCalledTimes(1)
  })

  it('un mes sin ningún precio acaba la serie en el anterior', async () => {
    serve({ '2025-12-31': 100, '2026-01-30': 110, '2026-03-31': 120 })

    const { closes, daily } = await benchmark('')

    expect(closes).toEqual([100, 110])
    expect(daily).toHaveLength(32)
  })

  it('un mes recién empezado y aún sin sesión vale el último cierre', async () => {
    at('2026-02-01T10:00:00Z')
    serve({ '2025-12-31': 100, '2026-01-30': 110 })

    const { closes, daily } = await benchmark('')

    expect(closes).toEqual([100, 110, 110])
    expect(daily).toHaveLength(33)
  })

  it('con otra moneda base, cada día va a su cambio', async () => {
    at('2026-02-03T20:00:00Z')
    yahoo.quote.mockResolvedValue(yahooQuote(0.5, '2026-02-03T19:59:00Z'))
    serve(
      { '2025-12-31': 100, '2026-01-15': 104, '2026-01-30': 110, '2026-02-03': 111 },
      { '2025-12-31': 0.8, '2026-01-15': 0.8, '2026-01-16': 1, '2026-01-30': 1, '2026-02-02': 1 },
    )

    const { closes, daily } = await benchmark('&base=USD')

    expect(closes).toEqual([125, 110, 222])
    expect(daily.slice(15, 17)).toEqual([130, 104])
  })
})
