import { afterEach, describe, expect, it, vi } from 'vitest'

import { yahooFinance } from '../../src/lib/server/yahoo-finance'
import { stalledFetch } from '../helpers/stalled-fetch'

describe('transporte de yahoo-finance2', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('permite las redirecciones del SDK para obtener la sesión antes de cotizar', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 301,
          headers: {
            Location: 'https://finance.yahoo.com/quote/AAPL/',
            'Set-Cookie': 'A1=test; Domain=.yahoo.com; Path=/; Max-Age=3600',
          },
        }),
      )
      .mockResolvedValueOnce(new Response('test-crumb'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            quoteResponse: { result: [], error: null },
          }),
        ),
      )
    vi.stubGlobal('fetch', fetchMock)

    await expect(yahooFinance.quote('NOT-FOUND')).resolves.toBeUndefined()
  })

  it('conserva el estado HTTP y Retry-After para enfriar las peticiones', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '120' } }),
        ),
    )

    await expect(yahooFinance.search('limited')).rejects.toMatchObject({
      name: 'YahooFinanceHttpError',
      status: 429,
      retryAfterMs: 120_000,
    })
  })

  it('corta a los cinco segundos una respuesta que se queda a medias', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', stalledFetch)
    const settled = vi.fn()
    yahooFinance.search('stalled').catch(settled)

    await vi.advanceTimersByTimeAsync(5_000)

    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ name: 'AbortError' }))
  })
})
