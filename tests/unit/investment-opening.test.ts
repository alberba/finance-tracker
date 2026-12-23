import { describe, expect, it } from 'vitest'

import { buildAccountPositions } from '../../src/domain/investment/positions'
import { calculateInstrumentUnits } from '../../src/domain/investment/valuation'
import type { Month } from '../../src/lib/month'
import { makeState } from '../helpers/state'
import type { Instrument, State, Transaction } from '../../src/scripts/types'

// #622 (ADR 0012): una posición sale solo de movimientos —la apertura suma
// títulos con su precio de coste y sin importe— y la cuenta es la del
// movimiento (su destino), nunca la del instrumento ni la categoría.

const instrument: Instrument = {
  id: 'i-xdwh',
  type: 'etf',
  symbol: 'XDWH',
  market: 'XETRA',
  currency: 'EUR',
  provider: 'yahoo',
  active: true,
}

function tx(id: string, date: string, patch: Partial<Transaction>): Transaction {
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'cash',
    categoryId: 'fondos',
    description: id,
    amount: 0,
    ...patch,
  }
}

function stateWith(transactions: Transaction[], extraInstrument: Partial<Instrument> = {}): State {
  return makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'tr', name: 'Trade Republic', openingBalance: 0 },
      { kind: 'investment', id: 'fondos', name: 'Fondos', openingBalance: 0 },
    ],
    categories: [{ id: 'fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 }],
    instruments: [{ ...instrument, ...extraInstrument }],
    quotes: {},
    transactions,
    wealthSnapshots: [],
    contributions: [],
  })
}

describe('movimiento de apertura (#622)', () => {
  it('la posición suma la apertura (títulos y coste, sin importe) y la compra posterior', () => {
    const state = stateWith([
      tx('t-open', '2026-01-05', {
        side: 'opening',
        units: 10,
        unitPrice: 100,
        instrumentId: 'i-xdwh',
        destinationAccountId: 'tr',
      }),
      tx('t-buy', '2026-02-05', {
        side: 'buy',
        units: 5,
        unitPrice: 120,
        amount: 600,
        instrumentId: 'i-xdwh',
        destinationAccountId: 'tr',
      }),
    ])

    const [position] = buildAccountPositions(state, 3)
    expect(position).toMatchObject({
      accountId: 'tr',
      instrumentId: 'i-xdwh',
      units: 15,
      averagePrice: (10 * 100 + 5 * 120) / 15,
      invested: 600,
    })
  })

  it('sin cuenta destino el movimiento no forma posición, aunque su categoría nombre otra cuenta', () => {
    const state = stateWith([
      tx('t-buy', '2026-02-05', {
        side: 'buy',
        units: 5,
        unitPrice: 120,
        amount: 600,
        instrumentId: 'i-xdwh',
        // Sin destino: la categoría «Fondos» ya no atribuye la cuenta (ADR 0012).
      }),
    ])

    expect(buildAccountPositions(state, 3)).toEqual([])
  })

  it('las unidades de un instrumento son la suma de sus movimientos, sin títulos iniciales guardados', () => {
    const state = stateWith([
      tx('t-open', '2026-01-05', {
        side: 'opening',
        units: 10,
        unitPrice: 100,
        instrumentId: 'i-xdwh',
        destinationAccountId: 'tr',
      }),
      tx('t-buy', '2026-02-05', {
        side: 'buy',
        units: 5,
        unitPrice: 120,
        amount: 600,
        instrumentId: 'i-xdwh',
        destinationAccountId: 'tr',
      }),
      tx('t-sell', '2026-03-05', {
        side: 'sell',
        units: 3,
        unitPrice: 130,
        amount: -390,
        instrumentId: 'i-xdwh',
        destinationAccountId: 'tr',
      }),
      tx('t-other', '2026-03-06', {
        side: 'buy',
        units: 99,
        unitPrice: 1,
        amount: 99,
        instrumentId: 'i-otro',
        destinationAccountId: 'tr',
      }),
    ])

    expect(calculateInstrumentUnits(instrument, state.transactions)).toBe(12)
  })

  it('sin fuente de precio, la posición vale el precio de su última operación en un mes pasado y su cierre hoy', () => {
    const state = stateWith(
      [
        tx('t-open', '2026-01-05', {
          side: 'opening',
          units: 10,
          unitPrice: 100,
          instrumentId: 'i-xdwh',
          destinationAccountId: 'tr',
        }),
        tx('t-buy', '2026-02-05', {
          side: 'buy',
          units: 5,
          unitPrice: 120,
          amount: 600,
          instrumentId: 'i-xdwh',
          destinationAccountId: 'tr',
        }),
      ],
      { provider: null },
    )
    state.wealthSnapshots = [{ id: 'snap', year: 2026, month: 3, balances: { tr: 9999 } }]

    const [past] = buildAccountPositions(state, 3)
    expect(past).toMatchObject({ units: 15, value: 1800, priced: true })
    const [today] = buildAccountPositions(state, 3, { quotes: true })
    expect(today).toMatchObject({ units: 15, value: 9999, priced: false })
  })
})
