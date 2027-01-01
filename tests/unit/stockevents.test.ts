import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  buildStockEventsTransactionPayload,
  changesWhatStockEventsKeeps,
} from '../../src/domain/stockevents/transaction-payload'
import { findSyncedMapping } from '../../src/domain/stockevents/symbol-mapping'
import { Effect } from 'effect'
import {
  checkStockEventsSymbols,
  createStockEventsTransaction,
  listStockEventsWatchlists,
  maskApiKey,
} from '../../src/lib/server/stockevents'
import { Http } from '../../src/lib/server/http'
import type { Instrument, StockEventsSettings, Transaction } from '../../src/scripts/types'
import { stalledFetch } from '../helpers/stalled-fetch'
import { makeMapping } from '../helpers/stockevents'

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
      makeMapping('VWCE'),
      makeMapping('BTC', { sync: false }),
      makeMapping('MSFT', { watchlistId: '' }),
    ],
  }

  it('devuelve el mapeo solo si está habilitado, con sync y lista', () => {
    expect(findSyncedMapping(settings, [], { symbol: 'vwce' })?.watchlistId).toBe('wl-1')
    expect(findSyncedMapping(settings, [], { symbol: 'BTC' })).toBeNull()
    expect(findSyncedMapping(settings, [], { symbol: 'MSFT' })).toBeNull()
    expect(findSyncedMapping({ ...settings, enabled: false }, [], { symbol: 'VWCE' })).toBeNull()
    expect(
      findSyncedMapping({ ...settings, apiKey: '' }, [], { symbol: 'VWCE' })?.watchlistId,
    ).toBe('wl-1')
  })
})

describe('mapeos guardados con el sufijo que los instrumentos ya no llevan', () => {
  const instrument = (symbol: string, market = '', id = symbol): Instrument => ({
    id,
    symbol,
    market,
    type: market === 'cripto' ? 'crypto' : 'etf',
    currency: 'EUR',
    active: true,
  })
  /** Tickers as the State holds them; the ones in `off` are not synced. */
  const settingsWith = (tickers: string[], off: string[] = []): StockEventsSettings => ({
    enabled: true,
    apiKey: '',
    symbolMappings: [
      ...tickers.map((ticker) => makeMapping(ticker)),
      ...off.map((ticker) => makeMapping(ticker, { sync: false, watchlistId: '' })),
    ],
  })
  const tickerOf = (
    settings: StockEventsSettings,
    instruments: Instrument[],
    { id, symbol } = instruments[0],
  ) => findSyncedMapping(settings, instruments, { symbol, instrumentId: id })?.targetSymbol

  const SAVED = [
    'BTC.CRYPTO',
    'ETH.CRYPTO',
    'PPFB.XETRA',
    'XDWH.XETRA',
    'IQQI.XETRA',
    'AGED.MI',
    'SSLN.LSE',
  ]
  const OFF = [
    'AMZN',
    'CSU',
    'MCD',
    'FONDOS',
    'ETF AGED',
    'ETF IQQI',
    'ETF XDWH',
    'FONDOSINDEXADOS',
  ]
  const OWNED = [
    instrument('BTC', 'cripto'),
    instrument('ETH', 'cripto'),
    ...['PPFB', 'XDWH', 'IQQI', 'AGED', 'SSLN', 'AMZN', 'CSU'].map((symbol) => instrument(symbol)),
  ]

  it.each([
    ['BTC', 'BTC.CRYPTO'],
    ['ETH', 'ETH.CRYPTO'],
    ['PPFB', 'PPFB.XETRA'],
    ['XDWH', 'XDWH.XETRA'],
    ['IQQI', 'IQQI.XETRA'],
    ['AGED', 'AGED.MI'],
    ['SSLN', 'SSLN.LSE'],
    ['AMZN', undefined],
    ['CSU', undefined],
  ])('%s se envía a %s', (symbol, ticker) => {
    const named = OWNED.find((item) => item.symbol === symbol)
    expect(tickerOf(settingsWith(SAVED, OFF), OWNED, named)).toBe(ticker)
  })

  it('la letra de una clase de acción no es un sufijo de mercado', () => {
    const settings = settingsWith(['BRK.B'])
    expect(tickerOf(settings, [instrument('BRK.B')])).toBe('BRK.B')
    expect(tickerOf(settings, [instrument('BRK')])).toBeUndefined()
    expect(tickerOf(settingsWith(['BRK.B.NYSE']), [instrument('BRK.B')])).toBe('BRK.B.NYSE')
  })

  it('el mapeo exacto apagado gana al que coincide sin sufijo', () => {
    expect(tickerOf(settingsWith(['PPFB.XETRA'], ['PPFB']), [instrument('PPFB')])).toBeUndefined()
  })

  it('con varios tickers para un símbolo decide el mercado, y si no decide no se envía', () => {
    const settings = settingsWith(['XDWH.XETRA', 'XDWH.LSE'])
    expect(tickerOf(settings, [instrument('XDWH')])).toBeUndefined()
    expect(tickerOf(settings, [instrument('XDWH', 'LSE')])).toBe('XDWH.LSE')
  })

  it('con el símbolo en varios mercados solo se envía el del ticker', () => {
    const settings = settingsWith(['XDWH.XETRA'])
    const xetra = instrument('XDWH', 'XETRA', 'xetra')
    const london = instrument('XDWH', 'LSE', 'london')
    const unknown = instrument('XDWH', '', 'unknown')
    const all = [xetra, london, unknown]
    expect(all.map((item) => tickerOf(settings, all, item))).toEqual([
      'XDWH.XETRA',
      undefined,
      undefined,
    ])
    expect(findSyncedMapping(settings, all, { symbol: 'XDWH' })).toBeNull()
  })

  it('una cripto y un valor con el mismo símbolo no comparten ticker', () => {
    const coin = instrument('BTC', 'cripto', 'coin')
    const share = instrument('BTC', '', 'share')
    const settings = settingsWith(['BTC.CRYPTO'])
    expect(tickerOf(settings, [coin, share], coin)).toBe('BTC.CRYPTO')
    expect(tickerOf(settings, [coin, share], share)).toBeUndefined()
    expect(tickerOf(settingsWith(['BTC.XETRA']), [coin])).toBeUndefined()
  })

  it('un mapeo que es el símbolo exacto de otro instrumento no se presta', () => {
    const instruments = [instrument('AGED'), instrument('AGED.MI')]
    expect(tickerOf(settingsWith(['AGED.MI']), instruments)).toBeUndefined()
  })

  it('un mapeo que nombra su activo solo sirve para él', () => {
    const named = (ticker: string, instrumentId: string) => makeMapping(ticker, { instrumentId })
    const gold = instrument('PPFB', '', 'oro')
    const other = instrument('XDWH', '', 'otro')
    const connected = (symbolMappings: StockEventsSettings['symbolMappings']) => ({
      enabled: true,
      apiKey: '',
      symbolMappings,
    })

    // Its ticker says PPFB, and still it is the other one's.
    for (const ticker of ['PPFB', 'PPFB.XETRA']) {
      const settings = connected([named(ticker, 'otro')])
      expect(tickerOf(settings, [gold, other], gold)).toBeUndefined()
      expect(tickerOf(settings, [gold, other], other)).toBe(ticker)
    }
    // It goes before one with the exact symbol, also for who only knows the symbol.
    const both = connected([makeMapping('PPFB'), named('XAU.LSE', 'oro')])
    expect(tickerOf(both, [gold])).toBe('XAU.LSE')
    expect(findSyncedMapping(both, [gold], { symbol: 'PPFB' })?.targetSymbol).toBe('XAU.LSE')
  })

  it('recuerda el cambio si la operación pasa al mismo símbolo en otro mercado', () => {
    const instruments = [instrument('XDWH', 'XETRA', 'xetra'), instrument('XDWH', 'LSE', 'london')]
    const before = { ...buyMovement, symbol: 'XDWH', instrumentId: 'xetra' }
    const after = { ...before, instrumentId: 'london' }
    const settings = settingsWith(['XDWH.XETRA', 'XDWH.LSE'])
    expect(changesWhatStockEventsKeeps(settings, instruments, { before, after }, 'EUR')).toBe(true)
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
})

it.each([
  ['la forma esperada', 'se_live_inventada0000111122223f9a', 'se_live_••••3f9a'],
  ['la forma esperada pero corta', 'se_live_abcdefgh', 'se_live_••••gh'],
  ['solo el prefijo', 'se_live_', 'se_live_••••'],
  ['otra forma', 'clave-de-otro-sitio', '••••itio'],
  ['otra forma y muy corta', 'abc', '••••'],
])('de una clave con %s no enseña más de 4 caracteres ni de una cuarta parte', (_, key, masked) => {
  expect(maskApiKey(key)).toBe(masked)
})
