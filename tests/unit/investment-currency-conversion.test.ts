import { describe, expect, it } from 'vitest'

import { buildAccountHoldings } from '../../src/domain/investment/positions'
import {
  buildPortfolioValuation,
  foreignPriceCurrencies,
} from '../../src/domain/investment/valuation'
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

  it('un instrumento sin fuente valora su última operación con el tipo de su divisa', () => {
    const { provider: _provider, ...manual } = instrument
    const state = portfolio({
      instruments: [manual],
      quotes: {},
      transactions: [{ ...buy, movementCurrency: 'GBP' }],
    })
    const fxRates = { 'GBP/EUR': { ...usdEur, rate: 1.2 } }

    expect(foreignPriceCurrencies(state)).toEqual(['GBP'])
    expect(buildAccountHoldings(state, 3, { fxRates }).positions[0].value).toBe(2040)
    expect(buildAccountHoldings(state, 3).positions[0]).toMatchObject({
      value: 1750,
      priced: false,
    })
  })

  it('solo pide tipos para las divisas en que cotiza la cartera, no para la moneda base', () => {
    expect(foreignPriceCurrencies(portfolio())).toEqual(['USD'])
    expect(foreignPriceCurrencies(portfolio({ currency: 'USD' }))).toEqual([])
  })
})
