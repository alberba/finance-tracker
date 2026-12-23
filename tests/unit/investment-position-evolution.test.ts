import { describe, expect, it } from 'vitest'

import { buildPositionEvolution } from '../../src/domain/investment/position-evolution'
import type { Month } from '../../src/lib/month'
import { makeState } from '../helpers/state'
import type { Instrument, State, Transaction } from '../../src/scripts/types'

function instrument(id: string, symbol: string, currency = 'EUR'): Instrument {
  return {
    id,
    type: 'crypto',
    symbol,
    market: 'cripto',
    currency,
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
  instrumentId: string,
  symbol: string,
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
    description: `${side} ${symbol}`,
    amount: side === 'buy' ? total : -total,
    side,
    units,
    unitPrice,
    symbol,
    instrumentId,
  }
}

function snapshot(month: number, value: number) {
  return {
    id: `snap-2026-${String(month).padStart(2, '0')}`,
    year: 2026,
    month: month as Month,
    balances: { crypto: value },
  }
}

// BTC: 1 unit in January, a second in February. ETH: 10 units in February.
function crypto(overrides: Record<string, unknown> = {}): State {
  return makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'crypto', name: 'Crypto', openingBalance: 0 },
    ],
    categories: [{ id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 0 }],
    instruments: [instrument('i-btc', 'BTC'), instrument('i-eth', 'ETH')],
    quotes: {},
    transactions: [
      operation('t1', '2026-01-10', 'buy', 1, 1000, 'i-btc', 'BTC'),
      operation('t2', '2026-02-10', 'buy', 1, 3000, 'i-btc', 'BTC'),
      operation('t3', '2026-02-12', 'buy', 10, 100, 'i-eth', 'ETH'),
    ],
    wealthSnapshots: [snapshot(1, 1100), snapshot(2, 6200), snapshot(3, 6800)],
    contributions: [],
    ...overrides,
  })
}

const eur = (closes: number[]) => ({ closes, currency: 'EUR' })

const valuesOf = (evolution: ReturnType<typeof buildPositionEvolution>, symbol: string) =>
  evolution.find((position) => position.symbol === symbol)?.values

describe('buildPositionEvolution', () => {
  it('con histórico, cada mes vale los títulos a fin de mes por el cierre de ese mes', () => {
    // Cierres: diciembre anterior y de enero a marzo.
    const evolution = buildPositionEvolution(crypto(), 'crypto', 3, {
      'i-btc': eur([900, 1100, 2500, 2600]),
      'i-eth': eur([90, 95, 110, 120]),
    })

    expect(valuesOf(evolution, 'BTC')).toEqual([0, 1100, 5000, 5200])
    expect(valuesOf(evolution, 'ETH')).toEqual([0, 0, 1100, 1200])
  })

  it('sin histórico, reparte el valor de la cuenta de cada cierre según lo invertido en cada instrumento', () => {
    const evolution = buildPositionEvolution(crypto(), 'crypto', 3, {})

    // Febrero: 6.200 con 4.000 de BTC y 1.000 de ETH invertidos. Marzo: 6.800.
    expect(valuesOf(evolution, 'BTC')).toEqual([0, 1100, 4960, 5440])
    expect(valuesOf(evolution, 'ETH')).toEqual([0, 0, 1240, 1360])
  })

  it('con histórico solo de una posición, la otra se queda con lo que le deja el cierre de la cuenta', () => {
    const evolution = buildPositionEvolution(crypto(), 'crypto', 3, {
      'i-btc': eur([900, 1100, 2500, 2600]),
    })

    expect(valuesOf(evolution, 'BTC')).toEqual([0, 1100, 5000, 5200])
    expect(valuesOf(evolution, 'ETH')).toEqual([0, 0, 1200, 1600])
  })

  it('un mes sin títulos vale cero aunque el instrumento tenga cierre', () => {
    const state = crypto({
      transactions: [
        operation('t1', '2026-01-10', 'buy', 1, 1000, 'i-btc', 'BTC'),
        operation('t2', '2026-03-05', 'sell', 1, 2600, 'i-btc', 'BTC'),
      ],
    })

    const evolution = buildPositionEvolution(state, 'crypto', 3, {
      'i-btc': eur([900, 1100, 2500, 2600]),
    })

    expect(valuesOf(evolution, 'BTC')).toEqual([0, 1100, 2500, 0])
  })

  it('convierte el cierre de cada mes con el tipo de ese mes, no con uno solo', () => {
    const evolution = buildPositionEvolution(crypto(), 'crypto', 3, {
      'i-btc': {
        closes: [1000, 1000, 2000, 2000],
        currency: 'USD',
        rates: [0.8, 0.9, 0.95, 0.85],
      },
    })

    expect(valuesOf(evolution, 'BTC')).toEqual([0, 900, 3800, 3400])
  })

  it('un mes sin tipo de cambio se estima con el cierre de la cuenta, no a la par', () => {
    const state = crypto({
      transactions: [operation('t1', '2026-01-10', 'buy', 1, 1000, 'i-btc', 'BTC')],
    })
    const evolution = buildPositionEvolution(state, 'crypto', 2, {
      'i-btc': { closes: [1000, 1000, 2000], currency: 'USD', rates: [0.8, 0.9, null] },
    })

    // Febrero: los 6.200 de la cuenta, no 2.000.
    expect(valuesOf(evolution, 'BTC')).toEqual([0, 900, 6200])
    expect(evolution[0].priced).toBe(false)
  })

  it('un mes con un tipo atrasado se convierte, pero la evolución deja de ser exacta', () => {
    const closes = {
      'i-btc': {
        closes: [1000, 1000, 2000],
        currency: 'USD',
        rates: [0.8, 0.9, 0.9],
        lateRates: [2],
      },
    }

    const [btc] = buildPositionEvolution(crypto(), 'crypto', 2, closes)
    expect(btc).toMatchObject({ values: [0, 900, 3600], priced: false })
    expect(buildPositionEvolution(crypto(), 'crypto', 1, closes)[0].priced).toBe(true)
  })
})
