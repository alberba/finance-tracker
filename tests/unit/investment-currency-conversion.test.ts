import { describe, expect, it } from 'vitest'

import { buildAccountHoldings, buildInvestmentToday } from '../../src/domain/investment/positions'
import {
  buildPortfolioValuation,
  foreignPriceCurrencies,
} from '../../src/domain/investment/valuation'
import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import type { Instrument, Quote, State, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

const instrument: Instrument = {
  id: 'i-msft',
  type: 'stock',
  symbol: 'MSFT',
  market: 'NASDAQ',
  currency: 'USD',
  provider: 'yahoo',
  active: true,
}

const quote: Quote = {
  instrumentId: 'i-msft',
  price: 200,
  currency: 'USD',
  timestamp: '2026-03-20T10:00:00Z',
  fetchedAt: '2026-03-20T10:00:00Z',
  dataType: 'unknown',
  source: 'yahoo',
  status: 'fresh',
  isStale: false,
  previousClose: null,
  changePercent: null,
}

const buy: Transaction = {
  id: 't1',
  date: '2026-03-02',
  month: 3,
  type: 'investment',
  accountId: 'cash',
  destinationAccountId: 'broker',
  categoryId: 'Acciones',
  description: 'Compra MSFT',
  amount: 1700,
  side: 'buy',
  units: 10,
  unitPrice: 170,
  symbol: 'MSFT',
  instrumentId: 'i-msft',
}

// Diez acciones a 200 USD en una cuenta que cerró el mes en 1.750 €.
const portfolio = (overrides: Partial<State> = {}): State =>
  makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 0 },
    ],
    instruments: [instrument],
    quotes: { 'i-msft': quote },
    transactions: [buy],
    wealthSnapshots: [{ id: 's', year: 2026, month: 3, balances: { broker: 1750 } }],
    contributions: [],
    ...overrides,
  })

const now = new Date('2026-03-20T10:05:00Z')
const usdEur = { rate: 0.9368, date: '2026-03-20', stale: false }

describe('posiciones que cotizan en otra divisa', () => {
  it('al vender lo que se abrió en dólares, sin cambio guardado, el saldo calculado es el mismo que el de hoy', () => {
    const other: Instrument = { ...instrument, id: 'i-san', symbol: 'SAN', currency: 'EUR' }
    const opening = { ...buy, amount: 0, side: 'opening', unitPrice: 100 } as const
    const state = portfolio({
      accounts: [
        { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
        { kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 1500 },
      ],
      instruments: [instrument, other],
      quotes: {},
      transactions: [
        { ...opening, id: 'o-usd', movementCurrency: 'USD' },
        { ...opening, id: 'o-eur', instrumentId: other.id, symbol: other.symbol },
        { ...buy, id: 's-usd', side: 'sell', amount: -600, date: '2026-03-10' },
      ],
      wealthSnapshots: [],
    })
    // A 0,5 € el dólar, de los 1.500 € iniciales 500 son de lo vendido y 1.000 de lo que queda.
    const fxRates = { 'USD/EUR': { ...usdEur, rate: 0.5 } }
    const today = buildInvestmentToday(state, { date: '2026-03-20', fxRates })

    const { groups } = buildWealthViewModel(state, 3, 2026, today)
    const broker = groups.flatMap((group) => group.rows).find((row) => row.id === 'broker')
    expect(broker).toMatchObject({ calculated: 1000, market: 1000 })
  })

  it('10 títulos a 200 USD con un cambio de 0,9368 valen 1.873,60 € en la posición y en el total', () => {
    const fxRates = { 'USD/EUR': usdEur }

    expect(
      buildAccountHoldings(portfolio(), 3, { quotes: true, fxRates }).positions[0],
    ).toMatchObject({
      value: 1873.6,
      priced: true,
      conversion: { currency: 'USD', amount: 2000, rate: usdEur },
    })
    expect(buildPortfolioValuation(portfolio(), { now, fxRates }).totalValue).toBe(1873.6)
  })

  it('sin tipo, la posición se estima con el cierre de la cuenta y no se convierte a la par', () => {
    // El tipo inverso no vale como tipo del par.
    const fxRates = { 'EUR/USD': usdEur }

    expect(
      buildAccountHoldings(portfolio(), 3, { quotes: true, fxRates }).positions[0],
    ).toMatchObject({
      value: 1750,
      priced: false,
      conversion: { currency: 'USD', amount: 2000, rate: null },
    })
    expect(buildPortfolioValuation(portfolio(), { now, fxRates }).instruments[0]).toMatchObject({
      value: 0,
      priced: false,
    })
  })

  it.each([
    [
      'guardada con su cambio',
      {
        movementCurrency: 'EUR',
        exchange: { currency: 'GBP', rate: 1.5, shownIn: 'base' as const },
      },
    ],
    ['antigua, sin él', { movementCurrency: 'GBP' }],
  ])('un instrumento sin fuente valora su última operación, %s, al tipo de hoy', (_, currency) => {
    const state = portfolio({
      instruments: [{ ...instrument, provider: undefined }],
      quotes: {},
      transactions: [{ ...buy, ...currency }],
    })
    const fxRates = { 'GBP/EUR': { ...usdEur, rate: 1.2 } }

    expect(foreignPriceCurrencies(state)).toEqual(['GBP'])
    expect(buildAccountHoldings(state, 3, { fxRates }).positions[0].value).toBe(2040)
    expect(buildAccountHoldings(state, 3).positions[0]).toMatchObject({
      value: 1750,
      priced: false,
    })
  })
})

describe('operaciones guardadas con su cambio (#694)', () => {
  const inDollars = (rate: number) => ({
    movementCurrency: 'EUR',
    exchange: { currency: 'USD', rate, shownIn: 'operation' as const },
  })

  it('el precio medio y el resultado de una posición comprada en dólares y en euros salen en euros', () => {
    const state = portfolio({
      transactions: [
        { ...buy, unitPrice: 200, amount: 1873.6, ...inDollars(0.9368) },
        { ...buy, id: 't2', unitPrice: 180, amount: 1800, movementCurrency: 'EUR' },
      ],
    })

    const [position] = buildAccountHoldings(state, 3, {
      quotes: true,
      fxRates: { 'USD/EUR': { ...usdEur, rate: 0.95 } },
    }).positions
    expect(position.averagePrice).toBeCloseTo(183.68, 10)
    expect(position).toMatchObject({ invested: 3673.6, value: 3800, gain: 126.4 })
  })

  it('el coste de una apertura usa su cambio, no el de hoy', () => {
    const opening = { ...buy, side: 'opening' as const, amount: 0, unitPrice: 100 }
    const state = portfolio({
      accounts: [{ kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 3000 }],
      instruments: [instrument, { ...instrument, id: 'i-vwce', symbol: 'VWCE' }],
      transactions: [
        { ...opening, ...inDollars(0.5) },
        { ...opening, id: 't2', instrumentId: 'i-vwce', movementCurrency: 'EUR' },
      ],
    })

    // Costaron 500 € y 1.000 €: el saldo inicial se reparte en esa proporción.
    const { positions } = buildAccountHoldings(state, 3, { fxRates: { 'USD/EUR': usdEur } })
    expect(Object.fromEntries(positions.map((item) => [item.symbol, item.invested]))).toEqual({
      MSFT: 1000,
      VWCE: 2000,
    })
  })
})
