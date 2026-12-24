import { describe, expect, it } from 'vitest'

import { accountLedgers } from '../../src/domain/investment/account-ledger'
import { accountValuesAt } from '../../src/domain/investment/calculations'
import {
  buildAccountPositions,
  buildUninstrumentedHoldings,
} from '../../src/domain/investment/positions'
import type { Month } from '../../src/lib/month'
import { makeState } from '../helpers/state'
import type { Instrument, Quote, State, Transaction } from '../../src/scripts/types'

function instrument(id: string, symbol: string, type: Instrument['type'] = 'crypto'): Instrument {
  return {
    id,
    type,
    symbol,
    market: type === 'crypto' ? 'cripto' : '',
    currency: 'EUR',
    provider: 'yahoo',
    active: true,
  }
}

function operation(
  id: string,
  date: string,
  side: 'buy' | 'sell',
  units: number,
  unitPrice: number,
  extra: Partial<Transaction> = {},
): Transaction {
  const total = units * unitPrice
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'cash',
    destinationAccountId: 'crypto',
    categoryId: 'Crypto',
    description: `${side} ${units}`,
    amount: side === 'buy' ? total : -total,
    side,
    units,
    unitPrice,
    ...extra,
  }
}

function quote(instrumentId: string, price: number, status: Quote['status'] = 'fresh'): Quote {
  return {
    instrumentId,
    price,
    currency: 'EUR',
    timestamp: '2026-03-10T10:00:00.000Z',
    fetchedAt: '2026-03-10T10:00:00.000Z',
    dataType: 'live',
    source: 'test',
    status,
    isStale: false,
    previousClose: null,
    changePercent: null,
  }
}

function crypto(overrides: Record<string, unknown> = {}): State {
  return makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'crypto', name: 'Crypto', openingBalance: 0 },
      { kind: 'investment', id: 'oro', name: 'Oro', openingBalance: 0 },
    ],
    categories: [
      { id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 0 },
      { id: 'Oro', kind: 'investment', name: 'Oro', sortOrder: 1 },
    ],
    instruments: [instrument('i-btc', 'BTC'), instrument('i-eth', 'ETH')],
    quotes: {},
    transactions: [
      operation('t1', '2026-01-10', 'buy', 1, 1000, { instrumentId: 'i-btc', symbol: 'BTC' }),
      operation('t2', '2026-02-10', 'buy', 1, 3000, { instrumentId: 'i-btc', symbol: 'BTC' }),
      operation('t3', '2026-02-12', 'buy', 10, 100, { instrumentId: 'i-eth', symbol: 'ETH' }),
    ],
    wealthSnapshots: [],
    contributions: [],
    ...overrides,
  })
}

const inAccount = (positions: ReturnType<typeof buildAccountPositions>, id: string) =>
  positions.filter((position) => position.accountId === id)

const marchValue = (state: State, accountId: string) =>
  accountValuesAt(accountLedgers(state))(2026, 3)(accountId)

describe('buildAccountPositions', () => {
  it('muestra todas las posiciones de una cuenta, cada una con sus títulos, precio medio e invertido', () => {
    const positions = inAccount(buildAccountPositions(crypto(), 3), 'crypto')

    expect(positions.map((position) => position.symbol).sort()).toEqual(['BTC', 'ETH'])
    const btc = positions.find((position) => position.symbol === 'BTC')!
    const eth = positions.find((position) => position.symbol === 'ETH')!
    expect(btc).toMatchObject({
      instrumentId: 'i-btc',
      units: 2,
      averagePrice: 2000,
      invested: 4000,
    })
    expect(eth).toMatchObject({
      instrumentId: 'i-eth',
      units: 10,
      averagePrice: 100,
      invested: 1000,
    })
  })

  it('sin cotización, reparte el valor de la cuenta en proporción a lo invertido y lo marca sin precio', () => {
    // La cuenta vale 5.200 según su cierre: 4.000 de BTC y 1.000 de ETH invertidos.
    const state = crypto({
      wealthSnapshots: [{ id: 'snap-2026-03', year: 2026, month: 3, balances: { crypto: 5200 } }],
    })

    const positions = inAccount(buildAccountPositions(state, 3), 'crypto')

    const btc = positions.find((position) => position.symbol === 'BTC')!
    const eth = positions.find((position) => position.symbol === 'ETH')!
    expect(btc).toMatchObject({ value: 4160, priced: false, gain: 160 })
    expect(eth).toMatchObject({ value: 1040, priced: false, gain: 40 })
    expect(btc.returnPct).toBeCloseTo(4)
    expect(btc.weight).toBeCloseTo(80)
    expect(eth.weight).toBeCloseTo(20)
  })

  it('con cotización, valora cada posición en títulos × precio y el peso sale de esos valores', () => {
    const state = crypto({
      quotes: { 'i-btc': quote('i-btc', 5000), 'i-eth': quote('i-eth', 200) },
    })

    const positions = inAccount(buildAccountPositions(state, 3, { quotes: true }), 'crypto')

    const btc = positions.find((position) => position.symbol === 'BTC')!
    const eth = positions.find((position) => position.symbol === 'ETH')!
    expect(btc).toMatchObject({ value: 10000, priced: true, gain: 6000 })
    expect(eth).toMatchObject({ value: 2000, priced: true, gain: 1000 })
    expect(btc.weight).toBeCloseTo((10000 / 12000) * 100)
  })

  it('ignora una cotización no disponible', () => {
    const state = crypto({ quotes: { 'i-btc': quote('i-btc', 5000, 'unavailable') } })

    const btc = inAccount(buildAccountPositions(state, 3, { quotes: true }), 'crypto').find(
      (position) => position.symbol === 'BTC',
    )!

    expect(btc.priced).toBe(false)
  })

  it('los movimientos sin instrumento ni títulos suman a la cuenta pero no forman posición', () => {
    const state = crypto({
      transactions: [
        ...crypto().transactions,
        {
          id: 'sin-instrumento',
          date: '2026-02-20',
          month: 2,
          type: 'investment',
          accountId: 'cash',
          categoryId: 'Crypto',
          description: 'Aportación por importe',
          amount: 500,
          destinationAccountId: 'crypto',
          instrumentId: 'i-btc',
          side: 'buy',
        },
      ],
    })

    const positions = inAccount(buildAccountPositions(state, 3), 'crypto')

    expect(positions).toHaveLength(2)
    // La cuenta vale 5.500; los 500 sin títulos no son de ninguna posición.
    expect(positions.map((position) => [position.symbol, position.value]).sort()).toEqual([
      ['BTC', 4000],
      ['ETH', 1000],
    ])
  })

  it('una posición vendida del todo no aparece', () => {
    const state = crypto({
      transactions: [
        ...crypto().transactions,
        operation('t4', '2026-03-01', 'sell', 10, 120, { instrumentId: 'i-eth', symbol: 'ETH' }),
      ],
    })

    const symbols = inAccount(buildAccountPositions(state, 3), 'crypto').map(
      (position) => position.symbol,
    )

    expect(symbols).toEqual(['BTC'])
  })

  it('una venta parcial resta títulos y no entra en el precio medio', () => {
    const state = crypto({
      transactions: [
        ...crypto().transactions,
        operation('t4', '2026-03-01', 'sell', 4, 120, { instrumentId: 'i-eth', symbol: 'ETH' }),
      ],
    })

    const eth = inAccount(buildAccountPositions(state, 3), 'crypto').find(
      (position) => position.symbol === 'ETH',
    )!

    expect(eth).toMatchObject({ units: 6, averagePrice: 100 })
  })

  // The state's order is not the date's: the trades are given out of order on purpose.
  it.each([
    [
      'tras vender todo, la recompra empieza una posición nueva con su propio precio',
      [
        operation('t3', '2026-03-10', 'buy', 10, 150, { instrumentId: 'i-eth' }),
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'sell', 10, 200, { instrumentId: 'i-eth' }),
      ],
      150,
    ],
    [
      'vender y recomprar el mismo día, sin hora, también',
      [
        operation('t3', '2026-02-10', 'buy', 10, 150, { instrumentId: 'i-eth' }),
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'sell', 10, 200, { instrumentId: 'i-eth' }),
      ],
      150,
    ],
    [
      // 10 at 100 € and 10 at 150 € were held together: 125 €.
      'comprar por la mañana y vender por la tarde no vacía la posición',
      [
        operation('t3', '2026-02-10', 'sell', 10, 200, { instrumentId: 'i-eth', time: '16:00' }),
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'buy', 10, 150, { instrumentId: 'i-eth', time: '09:30' }),
      ],
      125,
    ],
    [
      // 10 at 100 € were there all along and 10 more at 200 € came in: 150 € each.
      'una apertura apuntada después cuenta desde el principio y la venta no vacía la posición',
      [
        operation('t1', '2026-01-10', 'buy', 10, 200, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'sell', 10, 200, { instrumentId: 'i-eth' }),
        operation('t0', '2026-03-10', 'buy', 10, 100, {
          instrumentId: 'i-eth',
          side: 'opening',
          amount: 0,
        }),
      ],
      150,
    ],
    [
      // 5 left at 100 € and 5 at 200 €.
      'una venta parcial se lleva su parte del coste antes de recomprar',
      [
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'sell', 5, 100, { instrumentId: 'i-eth' }),
        operation('t3', '2026-03-10', 'buy', 5, 200, { instrumentId: 'i-eth' }),
      ],
      150,
    ],
    [
      // 100 € of the one left and 1.350 € of the nine new.
      'vender casi todo y recomprar da casi el precio de la recompra',
      [
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'sell', 9, 100, { instrumentId: 'i-eth' }),
        operation('t3', '2026-03-10', 'buy', 9, 150, { instrumentId: 'i-eth' }),
      ],
      145,
    ],
    [
      // Sold out with the 5 of that day: only the 10 at 200 € are left.
      'una venta ordenada antes que la compra del mismo día vacía igual la posición',
      [
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'buy', 5, 100, { instrumentId: 'i-eth' }),
        operation('t3', '2026-02-10', 'sell', 15, 100, { instrumentId: 'i-eth' }),
        operation('t4', '2026-03-10', 'buy', 10, 200, { instrumentId: 'i-eth' }),
      ],
      200,
    ],
    [
      // 2 of the 12 bought that day at 200 € covered the sale: 10 are left.
      'lo que compra ese día para cubrir la venta no carga su coste a lo que queda',
      [
        operation('t1', '2026-01-10', 'buy', 10, 100, { instrumentId: 'i-eth' }),
        operation('t2', '2026-02-10', 'buy', 12, 200, { instrumentId: 'i-eth' }),
        operation('t3', '2026-02-10', 'sell', 12, 100, { instrumentId: 'i-eth' }),
      ],
      200,
    ],
  ])('precio medio: %s', (_name, transactions, averagePrice) => {
    const [position] = buildAccountPositions(crypto({ transactions }), 3)
    expect(position.units).toBe(10)
    expect(position.averagePrice).toBeCloseTo(averagePrice, 6)
  })

  it('un movimiento sin instrumento no forma posición aunque su símbolo case con uno (#622)', () => {
    const state = crypto({
      transactions: [operation('t1', '2026-01-10', 'buy', 3, 100, { symbol: 'ETH' })],
    })

    expect(inAccount(buildAccountPositions(state, 3), 'crypto')).toHaveLength(0)
  })

  it('solo cuenta los movimientos hasta el mes de análisis', () => {
    const positions = inAccount(buildAccountPositions(crypto(), 1), 'crypto')

    expect(positions.map((position) => [position.symbol, position.units])).toEqual([['BTC', 1]])
  })

  it('no mezcla las posiciones de cuentas distintas', () => {
    const state = crypto({
      instruments: [instrument('i-btc', 'BTC'), instrument('i-sgln', 'SGLN', 'etf')],
      transactions: [
        operation('t1', '2026-01-10', 'buy', 1, 1000, { instrumentId: 'i-btc' }),
        operation('t2', '2026-01-11', 'buy', 4, 50, {
          instrumentId: 'i-sgln',
          categoryId: 'Oro',
          destinationAccountId: 'oro',
        }),
      ],
    })

    const positions = buildAccountPositions(state, 3)

    expect(positions.map((position) => [position.accountId, position.symbol])).toEqual([
      ['crypto', 'BTC'],
      ['oro', 'SGLN'],
    ])
  })
})

describe('cuenta de inversión destino del movimiento', () => {
  const withBitvavo = (transactions: Transaction[]) =>
    crypto({
      accounts: [
        { id: 'cash', kind: 'cash', name: 'Cuenta', openingBalance: 0 },
        { id: 'crypto', kind: 'investment', name: 'Crypto', openingBalance: 0 },
        { id: 'bitvavo', kind: 'investment', name: 'Bitvavo', openingBalance: 0 },
        { id: 'oro', kind: 'investment', name: 'Oro', openingBalance: 0 },
      ],
      categories: [
        { id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 0 },
        { id: 'Bitvavo', kind: 'investment', name: 'Bitvavo', sortOrder: 1 },
        { id: 'Oro', kind: 'investment', name: 'Oro', sortOrder: 2 },
      ],
      transactions,
    })

  it('la cuenta destino del movimiento decide dónde está la posición', () => {
    const state = withBitvavo([
      operation('t1', '2026-01-10', 'buy', 2, 100, {
        instrumentId: 'i-eth',
        symbol: 'ETH',
        destinationAccountId: 'bitvavo',
      }),
    ])

    const positions = buildAccountPositions(state, 3)

    expect(positions.map((position) => [position.accountId, position.symbol])).toEqual([
      ['bitvavo', 'ETH'],
    ])
    expect(marchValue(state, 'bitvavo')).toBe(200)
    expect(marchValue(state, 'crypto')).toBe(0)
  })

  it('un instrumento comprado en dos cuentas es una posición en cada una', () => {
    const state = withBitvavo([
      operation('t1', '2026-01-10', 'buy', 1, 100, {
        instrumentId: 'i-eth',
        destinationAccountId: 'crypto',
      }),
      operation('t2', '2026-01-11', 'buy', 3, 100, {
        instrumentId: 'i-eth',
        destinationAccountId: 'bitvavo',
      }),
    ])

    const positions = buildAccountPositions(state, 3)

    expect(
      positions.map((position) => [position.accountId, position.symbol, position.units]),
    ).toEqual([
      ['crypto', 'ETH', 1],
      ['bitvavo', 'ETH', 3],
    ])
  })

  it('sin cuenta destino el movimiento no suma a ninguna cuenta, aunque la categoría nombre otra (#622)', () => {
    const state = withBitvavo([
      operation('t1', '2026-01-10', 'buy', 1, 100, {
        instrumentId: 'i-eth',
        categoryId: 'Oro',
        destinationAccountId: undefined,
      }),
    ])

    expect(buildAccountPositions(state, 3)).toEqual([])
    expect(marchValue(state, 'oro')).toBe(0)
    expect(marchValue(state, 'crypto')).toBe(0)
  })

  it('una cuenta destino que ya no existe no atribuye el movimiento a ninguna cuenta', () => {
    const state = withBitvavo([
      operation('t1', '2026-01-10', 'buy', 1, 100, {
        instrumentId: 'i-eth',
        destinationAccountId: 'borrada',
      }),
    ])

    expect(buildAccountPositions(state, 3)).toEqual([])
    expect(marchValue(state, 'crypto')).toBe(0)
  })
})

describe('buildUninstrumentedHoldings', () => {
  const uninstrumented = (amount: number, accountId = 'crypto') => ({
    id: `sin-instrumento-${accountId}-${amount}`,
    date: '2026-02-20',
    month: 2,
    type: 'investment',
    accountId: 'cash',
    destinationAccountId: accountId,
    categoryId: 'Crypto',
    description: 'Aportación por importe',
    amount,
  })

  it('da lo que una cuenta tiene sin instrumento: el importe de esos movimientos y la parte de su valor', () => {
    const state = crypto({ transactions: [...crypto().transactions, uninstrumented(500)] })

    expect(buildUninstrumentedHoldings(state, 3)).toEqual([
      { accountId: 'crypto', invested: 500, value: 500 },
    ])
  })

  it('incluye una cuenta que solo tiene movimientos sin instrumento', () => {
    const state = crypto({ transactions: [...crypto().transactions, uninstrumented(200, 'oro')] })

    expect(buildUninstrumentedHoldings(state, 3)).toEqual([
      { accountId: 'oro', invested: 200, value: 200 },
    ])
  })

  it('no lista un importe despreciable ni una cuenta cuyas posiciones lo explican todo', () => {
    expect(buildUninstrumentedHoldings(crypto(), 3)).toEqual([])
    const dust = crypto({ transactions: [...crypto().transactions, uninstrumented(0.2)] })
    expect(buildUninstrumentedHoldings(dust, 3)).toEqual([])
  })
})
