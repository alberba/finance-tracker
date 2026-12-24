import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'

const demo = vi.hoisted(() => ({ isDemoMode: vi.fn(() => false) }))
vi.mock('../../src/scripts/demo-mode', () => demo)

import { ApiClientError } from '../../src/lib/client/api-error'
import { ClientHttp } from '../../src/lib/client/http'
import {
  fetchBenchmarkCloses,
  fetchInstrumentCloses,
  fetchMarketQuotes,
} from '../../src/services/market-api'

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

const run = <A>(
  effect: Effect.Effect<A, ApiClientError, ClientHttp>,
  request: typeof fetch,
): Promise<A> => Effect.runPromise(Effect.provideService(effect, ClientHttp, { request }))

beforeEach(() => {
  demo.isDemoMode.mockReturnValue(false)
})

describe('fetchBenchmarkCloses', () => {
  it('pide los cierres del índice y el año a la API', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ closes: [1, 2, 3] }))

    await expect(run(fetchBenchmarkCloses('msci-world', 2026), request)).resolves.toEqual([1, 2, 3])

    expect(request).toHaveBeenCalledWith(
      '/api/market/benchmark?id=msci-world&year=2026',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('devuelve vacío si la respuesta no trae cierres', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}))

    await expect(run(fetchBenchmarkCloses('sp-500', 2026), request)).resolves.toEqual([])
  })

  it('no consulta la red en modo demo', async () => {
    demo.isDemoMode.mockReturnValue(true)
    const request = vi.fn<typeof fetch>()

    await expect(run(fetchBenchmarkCloses('sp-500', 2026), request)).resolves.toEqual([])
    expect(request).not.toHaveBeenCalled()
  })

  it('falla con ApiClientError si la API responde con error', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: 'No se pudo consultar IBEX 35' }, 502))

    const error = await Effect.runPromise(
      Effect.flip(
        Effect.provideService(fetchBenchmarkCloses('ibex-35', 2026), ClientHttp, { request }),
      ),
    )
    expect(error).toBeInstanceOf(ApiClientError)
  })
})

describe('fetchInstrumentCloses', () => {
  const eth = { symbol: 'ETH', type: 'crypto', currency: 'EUR' } as const

  it('pide a la API los cierres mensuales del instrumento y el año', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ closes: [1, 2] }))

    await expect(run(fetchInstrumentCloses(eth, 2026, 'EUR'), request)).resolves.toEqual({
      closes: [1, 2],
      currency: 'EUR',
    })

    expect(request).toHaveBeenCalledWith(
      '/api/market/closes?symbol=ETH&type=crypto&currency=EUR&year=2026&base=EUR',
      expect.objectContaining({ method: 'GET' }),
    )
  })

  it('no consulta la red en modo demo', async () => {
    demo.isDemoMode.mockReturnValue(true)
    const request = vi.fn<typeof fetch>()

    await expect(run(fetchInstrumentCloses(eth, 2026, 'EUR'), request)).resolves.toEqual({
      closes: [],
      currency: 'EUR',
    })
    expect(request).not.toHaveBeenCalled()
  })
})

describe('fetchMarketQuotes', () => {
  const instruments = [{ id: 'fund', provider: 'yahoo' }] as never
  const fallback = { fund: { price: 12 } } as never

  it('no pide nada sin instrumentos', async () => {
    const request = vi.fn<typeof fetch>()

    await expect(run(fetchMarketQuotes([], fallback), request)).resolves.toEqual({})
    expect(request).not.toHaveBeenCalled()
  })

  it('manda instrumentos y cotizaciones de reserva y devuelve las cotizaciones', async () => {
    const quotes = { fund: { price: 13 } }
    const request = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ quotes }))

    await expect(run(fetchMarketQuotes(instruments, fallback), request)).resolves.toEqual(quotes)

    const [url, init] = request.mock.calls[0]
    expect(url).toBe('/api/market/quotes')
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toEqual({ instruments, fallbackQuotes: fallback })
  })

  describe('con más instrumentos de los que admite una petición', () => {
    const many = Array.from({ length: 55 }, (_, index) => ({
      id: `i${index}`,
      provider: 'yahoo',
    })) as never[]
    const known = Object.fromEntries(
      Array.from({ length: 55 }, (_, index) => [`i${index}`, { price: index }]),
    ) as never
    type Body = { instruments: { id: string }[]; fallbackQuotes: Record<string, unknown> }
    /** Como el servidor: 50 instrumentos por petición; falla la que lleve `failing`. */
    const server = (failing?: string) =>
      vi.fn<typeof fetch>(async (_url, init) => {
        const { instruments, fallbackQuotes } = JSON.parse(String(init?.body)) as Body
        if (instruments.some(({ id }) => id === failing)) return jsonResponse({}, 502)
        const quotes = instruments.slice(0, 50).map(({ id }) => [id, fallbackQuotes[id]])
        return jsonResponse({ quotes: Object.fromEntries(quotes) })
      })

    it('llegan las cotizaciones de todos, cada una con su reserva', async () => {
      await expect(run(fetchMarketQuotes(many, known), server())).resolves.toEqual(known)
    })

    it('si falla una petición conserva las cotizaciones de las demás', async () => {
      const quotes = await run(fetchMarketQuotes(many, known), server('i0'))

      expect(Object.keys(quotes)).toEqual(['i50', 'i51', 'i52', 'i53', 'i54'])
    })
  })

  it('falla si no responde ninguna petición', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}, 502))

    await expect(run(fetchMarketQuotes(instruments, fallback), request)).rejects.toBeInstanceOf(
      ApiClientError,
    )
  })

  it('devuelve vacío si la respuesta no trae cotizaciones', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({}))

    await expect(run(fetchMarketQuotes(instruments, fallback), request)).resolves.toEqual({})
  })
})
