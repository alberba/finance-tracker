import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  buildStockEventsTransactionPayload,
  findSyncedMapping,
} from '../../src/domain/stockevents/transaction-payload'
import { Effect } from 'effect'
import {
  checkStockEventsSymbols,
  createStockEventsTransaction,
  listStockEventsWatchlists,
} from '../../src/lib/server/stockevents'
import { Http } from '../../src/lib/server/http'
import type { StockEventsSettings, Transaction } from '../../src/scripts/types'
import { createEmptyState } from '../../src/stores/financial-state'
import { stalledFetch } from '../helpers/stalled-fetch'

const buyMovement: Transaction = {
  id: 'tx-1',
  date: '2026-07-15',
  month: 7,
  type: 'investment',
  accountId: 'broker',
  categoryId: 'ETF',
  description: 'Compra VWCE',
  amount: 1004.5,
  time: '10:30',
  symbol: 'VWCE',
  side: 'buy',
  unitPrice: 100,
  units: 10,
  fee: 4.5,
  movementCurrency: 'EUR',
}

const runWithHttp = <A, E>(effect: Effect.Effect<A, E, Http>, request: typeof fetch) =>
  Effect.runPromise(Effect.provideService(effect, Http, { request }))

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

describe('payload de transacción para Stock Events', () => {
  it('construye una compra con fecha ISO, títulos, precio y comisión', () => {
    const payload = buildStockEventsTransactionPayload(buyMovement, 'wl-1', 'EUR')
    expect(payload).toMatchObject({
      watchlistId: 'wl-1',
      symbol: 'VWCE',
      date: '2026-07-15T10:30:00Z',
      change: 10,
      price: 100,
      priceCurrency: 'EUR',
      feesAmount: 4.5,
      feesCurrency: 'EUR',
      type: 'buy',
    })
  })

  it('una operación en otra divisa se envía con su precio y su comisión originales (#694)', () => {
    const payload = buildStockEventsTransactionPayload(
      {
        ...buyMovement,
        amount: 941.02,
        exchange: { currency: 'USD', rate: 0.9368, shownIn: 'base' },
      },
      'wl-1',
      'EUR',
    )
    expect(payload).toMatchObject({
      price: 100,
      priceCurrency: 'USD',
      feesAmount: 4.5,
      feesCurrency: 'USD',
    })
  })

  it('usa cambio negativo para ventas y omite comisión a cero', () => {
    const payload = buildStockEventsTransactionPayload(
      { ...buyMovement, side: 'sell', fee: 0, amount: -1000 },
      'wl-1',
      'EUR',
    )
    expect(payload).toMatchObject({ change: -10, type: 'sell' })
    expect(payload).not.toHaveProperty('feesAmount')
  })

  it('usa el símbolo destino de Stock Events cuando está definido', () => {
    const payload = buildStockEventsTransactionPayload(buyMovement, 'wl-1', 'EUR', 'aged.mi')
    expect(payload?.symbol).toBe('AGED.MI')
    expect(buildStockEventsTransactionPayload(buyMovement, 'wl-1', 'EUR', '  ')?.symbol).toBe(
      'VWCE',
    )
  })

  it('usa el ticker .CRYPTO para movimientos cripto sin un destino distinto', () => {
    const cryptoMovement = { ...buyMovement, symbol: 'ETH', categoryId: 'Crypto' }
    expect(
      buildStockEventsTransactionPayload(cryptoMovement, 'wl-1', 'EUR', '', false, true)?.symbol,
    ).toBe('ETH.CRYPTO')
    expect(
      buildStockEventsTransactionPayload(cryptoMovement, 'wl-1', 'EUR', 'ETH', false, true)?.symbol,
    ).toBe('ETH.CRYPTO')
    expect(
      buildStockEventsTransactionPayload(cryptoMovement, 'wl-1', 'EUR', 'ETH.CRYPTO', false, true)
        ?.symbol,
    ).toBe('ETH.CRYPTO')
    expect(
      buildStockEventsTransactionPayload(cryptoMovement, 'wl-1', 'EUR', 'ETH-USD', false, true)
        ?.symbol,
    ).toBe('ETH-USD')
  })

  it('envía en la moneda base una operación sin otra moneda', () => {
    const movement = { ...buyMovement, movementCurrency: undefined }
    const payload = buildStockEventsTransactionPayload(movement, 'wl-1', 'USD')
    expect(payload?.priceCurrency).toBe('USD')
  })

  it('incluye la operación de efectivo sólo cuando se solicita', () => {
    expect(buildStockEventsTransactionPayload(buyMovement, 'wl-1', 'EUR')).not.toHaveProperty(
      'toCash',
    )
    expect(buildStockEventsTransactionPayload(buyMovement, 'wl-1', 'EUR', '', true)).toMatchObject({
      toCash: true,
    })
  })

  it('rechaza movimientos sin datos válidos', () => {
    expect(
      buildStockEventsTransactionPayload({ ...buyMovement, units: 0 }, 'wl-1', 'EUR'),
    ).toBeNull()
    expect(
      buildStockEventsTransactionPayload({ ...buyMovement, symbol: undefined }, 'wl-1', 'EUR'),
    ).toBeNull()
    expect(buildStockEventsTransactionPayload(buyMovement, '', 'EUR')).toBeNull()
  })
})

describe('resolución del mapeo de símbolos', () => {
  const settings: StockEventsSettings = {
    enabled: true,
    apiKey: 'se_live_x',
    symbolMappings: [
      { symbol: 'VWCE', sync: true, watchlistId: 'wl-1', targetSymbol: '', hidden: false },
      { symbol: 'BTC', sync: false, watchlistId: 'wl-1', targetSymbol: '', hidden: false },
      { symbol: 'MSFT', sync: true, watchlistId: '', targetSymbol: '', hidden: false },
    ],
  }

  it('devuelve el mapeo solo si está habilitado, con sync y lista', () => {
    expect(findSyncedMapping(settings, 'vwce')?.watchlistId).toBe('wl-1')
    expect(findSyncedMapping(settings, 'BTC')).toBeNull()
    expect(findSyncedMapping(settings, 'MSFT')).toBeNull()
    expect(findSyncedMapping({ ...settings, enabled: false }, 'VWCE')).toBeNull()
    expect(findSyncedMapping({ ...settings, apiKey: '' }, 'VWCE')?.watchlistId).toBe('wl-1')
  })
})

describe('estado de Stock Events por defecto', () => {
  it('aplica valores por defecto cuando no existe configuración', () => {
    expect(createEmptyState().stockEvents).toEqual({
      enabled: false,
      apiKey: '',
      tradesToCash: false,
      symbolMappings: [],
      cashMappings: [],
      cashSyncEntries: [],
    })
  })
})

describe('tiempo máximo de Stock Events', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('corta a los ocho segundos una respuesta que se queda a medias', async () => {
    vi.useFakeTimers()
    const settled = vi.fn()
    runWithHttp(listStockEventsWatchlists('se_live_x'), stalledFetch).then(settled, settled)

    await vi.advanceTimersByTimeAsync(8_000)

    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({ status: 504, message: 'Stock Events no respondió a tiempo' }),
    )
  })
})

describe('comprobación de símbolos contra Stock Events', () => {
  it('marca como en lista los presentes y valida el resto con alta y borrado', async () => {
    const calls: Array<{ url: string; method: string }> = []
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const method = init?.method || 'GET'
      calls.push({ url, method })
      if (url.endsWith('/watchlists/wl-1/symbols') && method === 'GET') {
        return jsonResponse({ data: [{ symbol: 'VWCE', isDeleted: false }] })
      }
      if (url.endsWith('/watchlists/wl-1/symbols') && method === 'POST') {
        return jsonResponse({ data: { watchlistId: 'wl-1', symbol: 'AAPL' } }, 201)
      }
      if (method === 'DELETE') {
        return new Response(null, { status: 204 })
      }
      return jsonResponse({ error: { code: 'not_found', message: 'no' } }, 404)
    })

    const results = await runWithHttp(
      checkStockEventsSymbols('se_live_x', [
        { symbol: 'VWCE', watchlistId: 'wl-1' },
        { symbol: 'AAPL', watchlistId: 'wl-1' },
      ]),
      fetchMock,
    )

    expect(results).toEqual([
      { symbol: 'VWCE', watchlistId: 'wl-1', status: 'in-watchlist' },
      { symbol: 'AAPL', watchlistId: 'wl-1', status: 'detected' },
    ])
    expect(calls.filter((call) => call.method === 'GET')).toHaveLength(1)
    expect(calls.some((call) => call.method === 'DELETE' && call.url.includes('AAPL'))).toBe(true)
  })

  it('reporta como no detectado un símbolo que Stock Events rechaza', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const method = init?.method || 'GET'
      if (method === 'GET') return jsonResponse({ data: [] })
      return jsonResponse({ error: { code: 'unknown_symbol', message: 'Unknown symbol' } }, 422)
    })
    const results = await runWithHttp(
      checkStockEventsSymbols('se_live_x', [{ symbol: 'NOPE', watchlistId: 'wl-1' }]),
      fetchMock,
    )
    expect(results[0]).toMatchObject({ symbol: 'NOPE', status: 'not-detected' })
  })

  it.each([408, 429])(
    'un %i al comprobar es un error temporal, no un símbolo desconocido',
    async (status) => {
      const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
        if (!init?.method || init.method === 'GET') return jsonResponse({ data: [] })
        return jsonResponse({ error: { message: 'Too many requests' } }, status)
      })
      const results = await runWithHttp(
        checkStockEventsSymbols('se_live_x', [{ symbol: 'AAPL', watchlistId: 'wl-1' }]),
        fetchMock,
      )
      expect(results[0]).toMatchObject({ status: 'error', message: 'Too many requests' })
    },
  )

  it('propaga errores de autenticación en lugar de marcarlos por símbolo', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ error: { code: 'unauthorized', message: 'nope' } }, 401),
    )
    await expect(
      runWithHttp(
        checkStockEventsSymbols('bad-key', [{ symbol: 'VWCE', watchlistId: 'wl-1' }]),
        fetchMock,
      ),
    ).rejects.toThrow('API key inválida o revocada')
  })
})

describe('creación de transacciones en Stock Events', () => {
  it('añade el símbolo a la lista si falta y luego crea la transacción', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const method = init?.method || 'GET'
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (url.endsWith('/watchlists/wl-1/symbols') && method === 'GET') {
        return jsonResponse({ data: [] })
      }
      if (url.endsWith('/watchlists/wl-1/symbols') && method === 'POST') {
        return jsonResponse({ data: { watchlistId: 'wl-1', symbol: 'VWCE' } }, 201)
      }
      if (url.endsWith('/transactions') && method === 'POST') {
        return jsonResponse({ data: { id: 'se-tx-1', watchlistId: 'wl-1', symbol: 'VWCE' } }, 201)
      }
      return jsonResponse({ error: { code: 'not_found', message: 'no' } }, 404)
    })

    const created = await runWithHttp(
      createStockEventsTransaction('se_live_x', {
        watchlistId: 'wl-1',
        symbol: 'VWCE',
        date: '2026-07-15T10:30:00Z',
        change: 10,
        price: 100,
        priceCurrency: 'EUR',
        type: 'buy',
      }),
      fetchMock,
    )

    expect(created).toEqual({ id: 'se-tx-1', watchlistId: 'wl-1', symbol: 'VWCE' })
    const transactionCall = calls.find((call) => call.url.endsWith('/transactions'))
    expect(transactionCall?.body).toMatchObject({ symbol: 'VWCE', change: 10, price: 100 })
    expect(
      calls.some((call) => call.method === 'POST' && call.url.endsWith('/watchlists/wl-1/symbols')),
    ).toBe(true)
    const authHeader = (fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>)
      ?.Authorization
    expect(authHeader).toBe('Bearer se_live_x')
  })

  it('crea efectivo sin intentar añadir CASH como símbolo de la lista', async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = []
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      const method = init?.method || 'GET'
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return jsonResponse(
        { data: { id: 'se-cash-1', watchlistId: 'wl-1', symbol: 'CASH_EUR' } },
        201,
      )
    })

    await runWithHttp(
      createStockEventsTransaction('se_live_x', {
        watchlistId: 'wl-1',
        symbol: 'CASH_EUR',
        date: '2026-07-19T00:00:00Z',
        change: 1,
        price: 100,
        priceCurrency: 'EUR',
        toCash: true,
        type: 'DEFAULT',
      }),
      fetchMock,
    )

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'POST',
      body: { symbol: 'CASH_EUR', price: 100, toCash: true },
    })
    expect(calls[0]?.url).toMatch(/\/transactions$/)
  })
})
