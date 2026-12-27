import { describe, expect, it } from 'vitest'

import { accountLedgers, investedFlows } from '../../src/domain/investment/account-ledger'
import { cumulativeReturn, sameMoneyInIndex } from '../../src/domain/investment/benchmarks'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import type { Month } from '../../src/lib/month'
import { makeState } from '../helpers/state'

describe('sameMoneyInIndex', () => {
  // From 31 December to 31 March: up in January, down in February, up again in March.
  const daily = Array.from({ length: 91 }, (_, day) => 100 + 20 * Math.sin(day / 12))
  const monthEnds = [0, 31, 59, 90]
  const closes = monthEnds.map((day) => daily[day])
  const dayOf = (date: string) => (Date.parse(date) - Date.parse('2025-12-31')) / 86_400_000

  /** The value of a fund that is the index itself, and what the same money makes in the index. */
  function compare(trades: Array<[date: string, units: number]>, prices: Array<number | null>) {
    const state = makeState({
      year: 2026,
      accounts: [{ kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 }],
      transactions: trades.map(([date, units]) => ({
        id: date,
        date,
        month: Number(date.slice(5, 7)) as Month,
        type: 'investment',
        accountId: 'bank',
        destinationAccountId: 'fund',
        categoryId: null,
        description: '',
        amount: units * daily[dayOf(date)],
        side: units < 0 ? 'sell' : 'buy',
      })),
      wealthSnapshots: ([1, 2, 3] as const).map((month) => {
        const held = trades.filter(([date]) => dayOf(date) <= monthEnds[month])
        const units = held.reduce((sum, [, traded]) => sum + traded, 0)
        return { id: `${month}`, year: 2026, month, balances: { fund: units * closes[month] } }
      }),
    })
    const mine = buildInvestmentDashboardViewModel(state, 3, 'simple').valueSeries[0].values
    const flows = investedFlows(accountLedgers(state), 2026)
    return { mine, index: sameMoneyInIndex(mine, flows, { closes, daily: prices }) }
  }

  it.each<[string, Array<[string, number]>]>([
    [
      'compras a mitad de mes',
      [
        ['2026-01-13', 10],
        ['2026-02-17', 5],
      ],
    ],
    [
      'una venta parcial',
      [
        ['2026-01-13', 10],
        ['2026-03-10', -4],
      ],
    ],
  ])('una cartera igual al índice empata con él: %s', (_, trades) => {
    const { mine, index } = compare(trades, daily)
    expect(index).toHaveLength(4)
    index.forEach((worth, month) => expect(worth).toBeCloseTo(mine[month], 1))
  })

  it('sin el precio del día de una compra, el índice acaba antes de ese mes', () => {
    expect(compare([['2026-02-17', 10]], []).index).toEqual([0, 0])
  })
})

describe('cumulativeReturn', () => {
  it('expresa la rentabilidad acumulada desde el primer cierre en porcentaje', () => {
    const result = cumulativeReturn([200, 220, 180])
    expect(result[0]).toBe(0)
    expect(result[1]).toBeCloseTo(10)
    expect(result[2]).toBeCloseTo(-10)
  })
})
