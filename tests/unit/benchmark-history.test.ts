import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'

const { chartMock } = vi.hoisted(() => ({ chartMock: vi.fn() }))
vi.mock('../../src/lib/server/yahoo-finance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/server/yahoo-finance')>()),
  yahooFinance: { chart: chartMock },
}))

import type { Benchmark } from '../../src/domain/investment/benchmarks'
import {
  clearClosesCache,
  loadBenchmarkCloses,
  loadInstrumentCloses,
  monthlyCloses,
} from '../../src/lib/server/benchmark-history'
import { Http } from '../../src/lib/server/http'
import { MarketQuoteError } from '../../src/lib/server/market-data'

const bar = (iso: string, close: number | null, adjclose?: number | null) => ({
  date: new Date(iso),
  close,
  ...(adjclose === undefined ? {} : { adjclose }),
})

describe('monthlyCloses', () => {
  it('ordena un cierre por mes empezando por diciembre del año anterior', () => {
    const closes = monthlyCloses(
      [
        bar('2025-12-01T00:00:00Z', 100),
        bar('2026-01-01T00:00:00Z', 101),
        bar('2026-02-01T00:00:00Z', 102),
      ],
      2026,
    )
    expect(closes).toEqual([100, 101, 102])
  })

  it('prefiere el cierre ajustado al cierre', () => {
    expect(monthlyCloses([bar('2025-12-01T00:00:00Z', 100, 95)], 2026)).toEqual([95])
    expect(monthlyCloses([bar('2025-12-01T00:00:00Z', 100, null)], 2026)).toEqual([100])
  })

  it('coloca en su mes una barra fechada el último día del mes anterior en UTC', () => {
    const closes = monthlyCloses(
      [bar('2025-11-30T23:00:00Z', 90), bar('2025-12-31T23:00:00Z', 100)],
      2026,
    )
    // 30-nov 23:00Z es diciembre (índice 0); 31-dic 23:00Z es enero (índice 1)
    expect(closes).toEqual([90, 100])
  })

  it('ignora cierres nulos o no finitos y barras fuera del año', () => {
    const closes = monthlyCloses(
      [
        bar('2025-11-01T00:00:00Z', 80),
        bar('2025-12-01T00:00:00Z', 100),
        bar('2026-01-01T00:00:00Z', null),
        bar('2026-02-01T00:00:00Z', Number.NaN),
        bar('2027-02-01T00:00:00Z', 200),
      ],
      2026,
    )
    expect(closes).toEqual([100])
  })

  it('un mes sin cierre corta la serie', () => {
    const closes = monthlyCloses(
      [
        bar('2025-12-01T00:00:00Z', 100),
        bar('2026-01-01T00:00:00Z', 101),
        bar('2026-03-01T00:00:00Z', 103),
      ],
      2026,
    )
    expect(closes).toEqual([100, 101])
  })

  it('sin barras devuelve vacío, y se queda con la última barra de un mismo mes', () => {
    expect(monthlyCloses([], 2026)).toEqual([])
    expect(
      monthlyCloses([bar('2025-12-01T00:00:00Z', 100), bar('2025-12-15T00:00:00Z', 105)], 2026),
    ).toEqual([105])
  })
})

describe('loadBenchmarkCloses', () => {
  const benchmark: Benchmark = { id: 'test', name: 'Índice de prueba', symbol: 'TEST.DE' }
  let counter = 0
  // La caché es de módulo: un año distinto por test evita acoplarlos.
  const nextYear = () => 2000 + ++counter

  beforeEach(() => {
    chartMock.mockReset()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('consulta Yahoo con el rango del año y devuelve los cierres mensuales', async () => {
    const year = nextYear()
    chartMock.mockResolvedValue({
      quotes: [bar(`${year - 1}-12-01T00:00:00Z`, 10), bar(`${year}-01-01T00:00:00Z`, 11)],
    })

    const closes = await Effect.runPromise(loadBenchmarkCloses(benchmark, year))

    expect(closes).toEqual([10, 11])
    expect(chartMock).toHaveBeenCalledWith('TEST.DE', {
      period1: `${year - 1}-12-01`,
      period2: `${year + 1}-01-01`,
      interval: '1mo',
    })
  })

  it('reutiliza la caché hasta que pasan seis horas', async () => {
    const year = nextYear()
    chartMock.mockResolvedValue({ quotes: [bar(`${year - 1}-12-01T00:00:00Z`, 10)] })

    await Effect.runPromise(loadBenchmarkCloses(benchmark, year))
    vi.advanceTimersByTime(5 * 60 * 60 * 1000)
    await Effect.runPromise(loadBenchmarkCloses(benchmark, year))
    expect(chartMock).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2 * 60 * 60 * 1000)
    await Effect.runPromise(loadBenchmarkCloses(benchmark, year))
    expect(chartMock).toHaveBeenCalledTimes(2)
  })

  it('la caché distingue símbolo y año', async () => {
    const year = nextYear()
    chartMock.mockResolvedValue({ quotes: [] })

    await Effect.runPromise(loadBenchmarkCloses(benchmark, year))
    await Effect.runPromise(loadBenchmarkCloses({ ...benchmark, symbol: 'OTRO.DE' }, year))
    await Effect.runPromise(loadBenchmarkCloses(benchmark, year + 1000))

    expect(chartMock).toHaveBeenCalledTimes(3)
  })

  it('falla con MarketQuoteError y no cachea si Yahoo falla', async () => {
    const year = nextYear()
    chartMock.mockRejectedValueOnce(new Error('boom'))

    const error = await Effect.runPromise(Effect.flip(loadBenchmarkCloses(benchmark, year)))
    expect(error).toBeInstanceOf(MarketQuoteError)
    expect(error.message).toBe('No se pudo consultar Índice de prueba.')

    chartMock.mockResolvedValueOnce({ quotes: [bar(`${year - 1}-12-01T00:00:00Z`, 7)] })
    await expect(Effect.runPromise(loadBenchmarkCloses(benchmark, year))).resolves.toEqual([7])
  })
})

describe('loadInstrumentCloses', () => {
  const load = (
    instrument: Parameters<typeof loadInstrumentCloses>[0],
    year = 2026,
    request: typeof fetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('sin red')),
  ) =>
    Effect.runPromise(
      Effect.provideService(loadInstrumentCloses(instrument, year), Http, { request }),
    )
  const share = { symbol: 'AAA', type: 'stock', currency: 'EUR' } as const
  const fund = { symbol: 'IE00B03HCZ61', type: 'fund', currency: 'EUR' } as const
  const navs = (days: Record<string, number>) =>
    vi.fn<typeof fetch>().mockImplementation(async () =>
      Response.json({
        TimeSeries: {
          Security: [
            {
              HistoryDetail: Object.entries(days).map(([EndDate, value]) => ({
                EndDate,
                Value: String(value),
              })),
            },
          ],
        },
      }),
    )

  beforeEach(() => {
    chartMock.mockReset()
    clearClosesCache()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('consulta los precios diarios con el ticker de Yahoo del instrumento, no con su símbolo visible', async () => {
    chartMock.mockResolvedValue({
      quotes: [bar('2025-12-01T00:00:00Z', 40_000), bar('2026-01-01T00:00:00Z', 42_000)],
    })

    const closes = await load({ symbol: 'BTC', type: 'crypto', currency: 'EUR' })

    expect(closes).toMatchObject({ closes: [40_000, 42_000], currency: 'EUR' })
    expect(chartMock).toHaveBeenCalledWith(
      'BTC-EUR',
      expect.objectContaining({ period1: '2025-12-01', interval: '1d' }),
    )
  })

  it('pasa a libras los cierres de un valor de Londres que cotiza en peniques', async () => {
    chartMock.mockResolvedValue({
      meta: { currency: 'GBp' },
      quotes: [bar('2025-12-01T00:00:00Z', 250), bar('2026-01-01T00:00:00Z', 300)],
    })

    await expect(load({ ...share, symbol: 'VOD.L' })).resolves.toMatchObject({
      closes: [2.5, 3],
      currency: 'GBP',
    })
  })

  it('da el precio sin descontar dividendos, en títulos de hoy, y los splits de cualquier año', async () => {
    chartMock.mockImplementation(async (_: string, { interval }: { interval: string }) => ({
      meta: { currency: 'USD' },
      ...(interval === '1d'
        ? { quotes: [bar('2025-12-31T14:30:00Z', 10, 9), bar('2026-01-30T14:30:00Z', 11, 10)] }
        : { quotes: [], events: { splits: [{ date: new Date('2024-06-10T13:30:00Z') }] } }),
    }))

    expect(await load(share)).toMatchObject({ closes: [10, 11], splits: ['2024-06-10'] })
  })

  // Yahoo tarda en dar el cierre del 30 de noviembre: deja su barra vacía y da aparte
  // el último precio, que puede ser de esa sesión, de la anterior o ya de diciembre.
  it.each([
    ['toma el último precio si es suyo', '2026-11-30T21:00:00Z', [48, 52], undefined],
    ['avisa si el último precio es anterior', '2026-11-27T18:00:00Z', [48, 52], [11]],
    [
      'avisa si el último precio ya es de diciembre',
      '2026-12-01T15:00:00Z',
      [48, 49, 52],
      [11, 12],
    ],
  ])(
    'sin el cierre de la última sesión del mes, %s',
    async (_, lastTradeAt, closes, lateCloses) => {
      vi.setSystemTime(new Date('2026-12-01T15:01:00Z'))
      chartMock.mockResolvedValue({
        meta: {
          currency: 'USD',
          exchangeTimezoneName: 'America/New_York',
          regularMarketTime: new Date(lastTradeAt),
          regularMarketPrice: 52,
        },
        quotes: [
          bar('2026-10-30T13:30:00Z', 48),
          bar('2026-11-27T14:30:00Z', 49),
          bar('2026-11-30T14:30:00Z', null),
        ],
      })

      const series = await load(share)
      expect(series.closes.slice(10)).toEqual(closes)
      expect(series.lateCloses).toEqual(lateCloses)
    },
  )

  it('cada sesión cuenta en el día de su bolsa: en Nueva Zelanda el 1 de diciembre abre el 30 en UTC', async () => {
    chartMock.mockResolvedValue({
      meta: { currency: 'NZD', exchangeTimezoneName: 'Pacific/Auckland' },
      quotes: [bar('2026-11-29T21:00:00Z', 0.38), bar('2026-11-30T21:00:00Z', 0.5)],
    })

    expect((await load(share)).closes.slice(11)).toEqual([0.38, 0.5])
  })

  it('un valor que empezó a cotizar a mitad de año tiene los cierres desde entonces', async () => {
    chartMock.mockResolvedValue({
      quotes: [bar('2026-02-01T00:00:00Z', 20), bar('2026-03-01T00:00:00Z', 21)],
    })

    expect((await load(share)).closes).toEqual([null, null, 20, 21])
  })

  it('un fondo que Yahoo no conoce toma de Morningstar el último valor liquidativo de cada mes', async () => {
    chartMock.mockRejectedValue(new Error('Not Found'))
    const request = navs({
      '2026-10-30': 63.65,
      '2026-11-27': 62.57,
      '2026-11-30': 63.28,
      '2026-12-22': 64,
    })

    const { closes, currency } = await load(fund, 2026, request)

    expect(currency).toBe('EUR')
    expect(closes.slice(10)).toEqual([63.65, 63.28, 64])
  })

  it('un fondo que aún no ha publicado el valor de fin de mes avisa de que el que da es anterior', async () => {
    vi.setSystemTime(new Date('2026-12-01T08:00:00Z'))
    chartMock.mockRejectedValue(new Error('Not Found'))

    const early = await load(fund, 2026, navs({ '2026-10-30': 63.65, '2026-11-27': 62.57 }))
    expect(early).toMatchObject({ lateCloses: [11] })

    // It comes out hours later: the first answer is not kept for the whole day.
    vi.setSystemTime(new Date('2026-12-01T18:00:00Z'))
    const later = await load(fund, 2026, navs({ '2026-10-30': 63.65, '2026-11-30': 63.28 }))
    expect(later.closes.slice(10)).toEqual([63.65, 63.28])
    expect(later.lateCloses).toBeUndefined()
  })

  it.each([
    ['festivo: vale la sesión anterior', share, '2025-12-30', 100, undefined],
    ['más de siete días sin cotizar', share, '2025-12-23', 100, [0]],
    ['fondo: vale el valor de Morningstar', fund, '2025-12-30', 99, undefined],
  ])(
    'un mes que acaba antes de su último día laborable: %s',
    async (_, instrument, lastDay, december, lateCloses) => {
      chartMock.mockResolvedValue({
        quotes: [bar(`${lastDay}T08:00:00Z`, 100), bar('2026-01-30T08:00:00Z', 110)],
      })

      const series = await load(
        instrument,
        2026,
        navs({ '2025-12-30': 100, '2025-12-31': 99, '2026-01-30': 110 }),
      )
      expect(series.closes).toEqual([december, 110])
      expect(series.lateCloses).toEqual(lateCloses)
    },
  )

  it('sin Morningstar, un fondo al que Yahoo no da el último día laborable queda en duda', async () => {
    chartMock.mockResolvedValue({
      quotes: [bar('2025-12-30T08:00:00Z', 100), bar('2026-01-30T08:00:00Z', 110)],
    })

    expect(await load(fund)).toMatchObject({ closes: [100, 110], lateCloses: [0] })
  })

  it('el precio de la última sesión del mes es el cierre media hora después de acabar', async () => {
    const answerAt = async (now: string, lastTradeAt: string, price: number) => {
      vi.setSystemTime(new Date(now))
      chartMock.mockResolvedValue({
        meta: {
          exchangeTimezoneName: 'America/New_York',
          regularMarketTime: new Date(lastTradeAt),
          regularMarketPrice: price,
          currentTradingPeriod: {
            regular: {
              start: new Date('2026-11-30T14:30:00Z'),
              end: new Date('2026-11-30T21:00:00Z'),
            },
          },
        },
        quotes: [bar('2026-11-30T14:30:00Z', price)],
      })
      const { closes, lateCloses } = await load(share)
      return [closes.at(-1), lateCloses]
    }

    expect(await answerAt('2026-11-30T18:00:00Z', '2026-11-30T17:59:00Z', 50)).toEqual([50, [11]])
    expect(await answerAt('2026-11-30T21:15:00Z', '2026-11-30T20:55:00Z', 51)).toEqual([51, [11]])
    // Still 30 November in UTC, already December for a user in Madrid.
    expect(await answerAt('2026-11-30T23:30:00Z', '2026-11-30T21:00:00Z', 52)).toEqual([
      52,
      undefined,
    ])
  })

  it('falla con MarketQuoteError si Yahoo no responde', async () => {
    chartMock.mockRejectedValue(new Error('Yahoo caído'))

    await expect(load({ symbol: 'ETH', type: 'crypto', currency: 'EUR' })).rejects.toBeInstanceOf(
      MarketQuoteError,
    )
  })
})
