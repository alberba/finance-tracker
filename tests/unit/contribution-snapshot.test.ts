import { describe, expect, it } from 'vitest'

import { cumulativeReturn } from '../../src/domain/investment/benchmarks'
import { twrSeries, twrStart } from '../../src/domain/investment/contributions'
import type { Month } from '../../src/lib/month'
import { dropRows, maxDrawdown } from '../../src/neon/sections/investment/view-model'
import type { Contribution, State, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

describe('TWR desde snapshots guardados', () => {
  it('una aportación guardada sin su movimiento es dinero que entra, no ganancia', () => {
    // January: 100 € go into the cash account with no movement that says so, only the saved
    // contribution, and the snapshot already includes them. February: nothing moves.
    const contribution = (date: string, portfolioValue: number, flow: number) => ({
      id: `contrib-${date}`,
      date,
      amount: flow,
      portfolioDate: date,
      portfolioValue,
      flow,
      flowAllocations: flow > 0 ? [{ accountId: 'cash', amount: flow }] : [],
      flowSource: 'allocations' as const,
      warnings: [],
    })
    const state = makeState({
      year: 2026,
      accounts: [
        { kind: 'cash', id: 'cash', name: 'MyInvestor', openingBalance: 1200 },
        { kind: 'investment', id: 'fund', name: 'Fund', openingBalance: 1000 },
      ],
      twrLiquidityAccountIds: ['cash'],
      transactions: [],
      contributions: [contribution('2026-01-31', 2200, 100), contribution('2026-02-28', 2300, 0)],
      wealthSnapshots: [
        { id: 'snap-2026-01', year: 2026, month: 1, balances: { cash: 1300, fund: 1000 } },
        { id: 'snap-2026-02', year: 2026, month: 2, balances: { cash: 1300, fund: 1000 } },
      ],
    })

    const series = twrSeries(state, 2)
    expect(series[1]).toBeCloseTo(0, 6)
    expect(series[2]).toBeCloseTo(0, 6)
  })
})

describe('TWR sin aportaciones guardadas: el flujo sale de los movimientos', () => {
  /** Money into (positive) or out of the fund, paid from or to the bank unless told otherwise. */
  const trade = (date: string, amount: number, extra: Partial<Transaction> = {}): Transaction => ({
    id: `${date}-${amount}`,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'bank',
    destinationAccountId: 'fund',
    categoryId: null,
    description: '',
    amount,
    side: amount < 0 ? 'sell' : 'buy',
    units: Math.abs(amount) / 100,
    unitPrice: 100,
    ...extra,
  })
  /** A close, «2026-03», with what each account is worth. */
  const close = (at: string, balances: Record<string, number>) => ({
    id: at,
    year: Number(at.slice(0, 4)),
    month: Number(at.slice(5)) as Month,
    balances,
  })
  const stateOf = (patch: Partial<State>) =>
    makeState({
      year: 2026,
      accounts: [
        { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 9000 },
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
      ],
      ...patch,
    })
  const expectTwr = (state: State, month: Month, expected: number[]) => {
    const series = twrSeries(state, month)
    expect(series).toHaveLength(expected.length)
    expected.forEach((pct, index) => expect(series[index]).toBeCloseTo(pct, 6))
    return series
  }

  describe('frente al índice, con una cuenta que solo tiene ese índice', () => {
    const closes = [80, 84, 88, 90, 92, 91, 94, 96, 95, 97, 98, 99, 100]
    // Even between two month ends, but for a jump on 15 September.
    const daily = Array.from({ length: 366 }, (_, day) => {
      if (day === 258) return 99
      const date = new Date(Date.UTC(2026, 0, day))
      const month = day ? date.getUTCMonth() + 1 : 1
      const days = new Date(Date.UTC(2026, month, 0)).getUTCDate()
      const gone = day ? date.getUTCDate() / days : 0
      return closes[month - 1] + (closes[month] - closes[month - 1]) * gone
    })
    const months = closes.map((_, month) => month).slice(1) as Month[]
    /** Every month closed at the index's price, with the units held after each of these trades. */
    const holding = (trades: Array<{ date: string; units: number; price: number }>) =>
      stateOf({
        transactions: trades.map(({ date, units, price }) => trade(date, units * price)),
        wealthSnapshots: months.map((month) => {
          const at = `2026-${String(month).padStart(2, '0')}`
          const units = trades
            .filter(({ date }) => date.slice(0, 7) <= at)
            .reduce((sum, held) => sum + held.units, 0)
          return close(at, { fund: units * closes[month] })
        }),
      })
    const prices = { closes, daily, firstDay: '2025-12-31' }
    const gapAtYearEnd = (state: State) =>
      twrSeries(state, 12).at(-1)! - cumulativeReturn(prices, twrStart(state)).at(-1)!

    it.each([
      ['ya la tenía en diciembre', '2025-12-31', 80],
      ['compra el 30 de septiembre', '2026-09-30', 97],
      ['compra a mitad de septiembre', '2026-09-15', 99],
    ])('la diferencia es 0 si %s', (_, date, price) => {
      expect(gapAtYearEnd(holding([{ date, units: 10, price }]))).toBeCloseTo(0, 6)
    })

    it('la primera compra del mes en curso cuenta desde su día hasta hoy', () => {
      const state = stateOf({ transactions: [trade('2026-09-05', 1000)] })
      const today = { date: '2026-09-10', year: 2026, month: 9 as Month, accounts: new Map() }
      expect(twrStart(state, today)).toEqual({ at: 8.5, date: '2026-09-05' })
    })

    it('vender todo y volver a comprar no vuelve a empezar el índice', () => {
      const state = holding([
        { date: '2026-02-28', units: 10, price: 88 },
        { date: '2026-04-30', units: -10, price: 92 },
        { date: '2026-09-30', units: 10, price: 97 },
      ])
      expect(twrStart(state)).toEqual({ at: 2, date: '2026-02-28' })
    })
  })

  it('tres compras de 1.000 € a precio plano dan 0 %', () => {
    const state = stateOf({
      transactions: ['01', '02', '03'].map((month) => trade(`2026-${month}-10`, 1000)),
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 2000 }),
        close('2026-03', { fund: 3000 }),
      ],
    })
    expectTwr(state, 3, [0, 0, 0, 0])
  })

  it('vender la mitad a precio plano no es una caída', () => {
    const state = stateOf({
      transactions: [trade('2026-01-10', 3000), trade('2026-02-10', -1500)],
      wealthSnapshots: [close('2026-01', { fund: 3000 }), close('2026-02', { fund: 1500 })],
    })
    expect(dropRows(maxDrawdown(expectTwr(state, 2, [0, 0, 0])), [0, 3000, 1500], 'EUR')).toEqual(
      [],
    )
  })

  it('lo que gana y pierde el mercado sí cuenta, sin lo que entró', () => {
    // February: 200 € on 1.000 € all the month and 1.000 € for 18 of its 28 days, +12,17 %.
    // March: 1.980 € on 2.200 €, −10 %.
    const february = 1 + 200 / (1000 + (1000 * 18) / 28)
    const state = stateOf({
      transactions: [trade('2026-01-10', 1000), trade('2026-02-10', 1000)],
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 2200 }),
        close('2026-03', { fund: 1980 }),
      ],
    })
    expectTwr(state, 3, [0, 0, (february - 1) * 100, (february * 0.9 - 1) * 100])
  })

  it('el año parte del último cierre del anterior, no de lo ganado hasta entonces', () => {
    // 2025 ends +50 %; January goes from 1.500 to 1.650 € and February stays flat.
    const state = stateOf({
      transactions: [trade('2025-11-10', 1000)],
      wealthSnapshots: [
        close('2025-11', { fund: 1000 }),
        close('2025-12', { fund: 1500 }),
        close('2026-01', { fund: 1650 }),
        close('2026-02', { fund: 1650 }),
      ],
    })
    expectTwr(state, 2, [0, 10, 10])
  })

  it('vender todo y volver a comprar conserva lo ganado y sigue desde ahí', () => {
    // Sold for 1.300 € what was worth 1.001 €: 1300/1001. 2.000 € go back in and are worth
    // 2.100 € in March (+5 %): 1365/1001. April is flat.
    const out = (1300 / 1001 - 1) * 100
    const back = (1365 / 1001 - 1) * 100
    const state = stateOf({
      transactions: [
        trade('2026-01-10', 1001),
        trade('2026-02-10', -1300),
        trade('2026-03-10', 2000),
      ],
      wealthSnapshots: [
        close('2026-01', { fund: 1001 }),
        close('2026-02', { fund: 0 }),
        close('2026-03', { fund: 2100 }),
        close('2026-04', { fund: 2100 }),
      ],
    })
    expectTwr(state, 4, [0, 0, out, back, back])
  })

  it('comprar con la liquidez de la cartera no es un aporte, y lo que entra en ella sí', () => {
    // 500 € come from the bank to the broker; the 1.000 € purchase moves inside the portfolio.
    // 3.800 € less those 500 € are 300 € won on 3.000 € and 500 € for 23 of 28 days.
    const state = stateOf({
      accounts: [
        { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 9000 },
        { kind: 'cash', id: 'broker', name: 'Broker', openingBalance: 3000 },
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
      ],
      twrLiquidityAccountIds: ['broker'],
      transactions: [
        trade('2026-02-10', 1000, { accountId: 'broker' }),
        trade('2026-02-05', 500, {
          type: 'saving',
          destinationAccountId: 'broker',
          side: undefined,
        }),
      ],
      wealthSnapshots: [
        close('2026-01', { broker: 3000, fund: 0 }),
        close('2026-02', { broker: 2500, fund: 1300 }),
      ],
    })
    expectTwr(state, 2, [0, 0, (300 / (3000 + (500 * 23) / 28)) * 100])
  })

  it('una cuenta que llega con una apertura entra con lo que costó', () => {
    const state = stateOf({
      accounts: [
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
        { kind: 'investment', id: 'old', name: 'Otra', openingBalance: 0 },
      ],
      transactions: [
        trade('2026-01-10', 1000),
        trade('2026-02-10', 0, {
          side: 'opening',
          units: 50,
          unitPrice: 80,
          destinationAccountId: 'old',
        }),
      ],
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 1000, old: 5000 }),
        close('2026-03', { fund: 1000, old: 5600 }),
      ],
    })
    // February: 1.000 € won on 1.000 € and the 4.000 € it cost for 18 of 28 days. March, 10 % more.
    expectTwr(state, 3, [0, 0, 28, 40.8])
  })

  it('una cuenta que aparece en un cierre sin movimientos entra con lo que vale', () => {
    const state = stateOf({
      accounts: [
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
        { kind: 'investment', id: 'old', name: 'Otra', openingBalance: 0 },
      ],
      transactions: [trade('2026-01-10', 1000)],
      wealthSnapshots: [
        close('2026-01', { fund: 1000 }),
        close('2026-02', { fund: 1000, old: 5000 }),
        close('2026-03', { fund: 1000, old: 5600 }),
      ],
    })
    expectTwr(state, 3, [0, 0, 0, 10])
  })

  it('una compra que ya recoge una aportación guardada no se descuenta otra vez', () => {
    const saved: Contribution = {
      id: 'c1',
      date: '2026-02-03',
      amount: 300,
      portfolioDate: '2026-02-03',
      portfolioValue: 1000,
      flow: 300,
      flowAllocations: [],
      flowSource: 'direct',
      warnings: [],
    }
    // February: 300 € of the saved contribution and 50 € more; 1.350 € is flat.
    const state = stateOf({
      transactions: [trade('2026-01-10', 1000), trade('2026-02-03', 300), trade('2026-02-15', 50)],
      contributions: [saved],
      wealthSnapshots: [close('2026-01', { fund: 1000 }), close('2026-02', { fund: 1350 })],
    })
    expectTwr(state, 2, [0, 0, 0])
  })

  it.each([
    // The 1.000 € of the 3rd work 28 of January's 31 days: 1.000 × 28/31 = 903,23 €.
    ['1.000 € y 1.000 € el día 3, +5 %', 1000, [2094.8], [4.98]],
    ['100 € y 1.000 € el día 3, +5 %', 100, [1149.83], [4.97]],
    ['100 € y 1.000 € el día 3, −9 % y recuperado después', 100, [1009.7, 1109.56], [-9, 0]],
    ['100 € y 1.000 € el día 3, −10 % ese mismo mes', 100, [998.98], [-10.07]],
    ['la compra del día 3 abre la cartera: cuenta desde ese día', 0, [1100], [10]],
  ])('una compra grande no infla la rentabilidad: %s', (_name, start, values, expected) => {
    const state = stateOf({
      accounts: [{ kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: start }],
      transactions: [trade('2026-01-03', 1000)],
      wealthSnapshots: values.map((fund, index) => close(`2026-0${index + 1}`, { fund })),
    })
    const series = twrSeries(state, values.length as Month)
    expect(series[0]).toBe(0)
    expected.forEach((pct, index) => expect(series[index + 1]).toBeCloseTo(pct, 1))
  })

  it('sin compras, el saldo inicial es el punto de partida', () => {
    const state = stateOf({
      accounts: [{ kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 1000 }],
      wealthSnapshots: [close('2026-01', { fund: 1100 })],
    })
    expectTwr(state, 1, [0, 10])
  })

  it('lo ganado hasta el primer cierre cuenta en ese cierre', () => {
    const state = stateOf({
      transactions: [trade('2026-01-10', 1000)],
      wealthSnapshots: [close('2026-03', { fund: 1200 })],
    })
    expectTwr(state, 3, [0, 0, 0, 20])
  })

  it('retirar casi todo a principio de mes no convierte una caída pequeña en una enorme', () => {
    // 990 € out on 2 March and the 10 € left fall to 5 €: 5 € lost of 1.000 €, not of 73 €.
    const state = stateOf({
      transactions: [trade('2026-02-10', 1000), trade('2026-03-02', -990)],
      wealthSnapshots: [close('2026-02', { fund: 1000 }), close('2026-03', { fund: 5 })],
    })
    expectTwr(state, 3, [0, 0, 0, -0.5])
  })

  it('un mes en que se vende todo acaba en la última venta', () => {
    // 1.000 € more on the 5th and all sold on the 10th for 2.200 €: 200 € on 1.000 € and
    // 1.000 € for 5 of those 10 days.
    const state = stateOf({
      transactions: [
        trade('2026-01-10', 1000),
        trade('2026-02-05', 1000),
        trade('2026-02-10', -2200),
      ],
      wealthSnapshots: [close('2026-01', { fund: 1000 }), close('2026-02', { fund: 0 })],
    })
    expectTwr(state, 2, [0, 0, (200 / 1500) * 100])
  })

  it.each([
    ['gana', 10_201, 1],
    ['pierde', 9_999, -1],
  ])('una compra grande del último día no se lleva a lo poco que había: %s', (_, value, pct) => {
    // 100 € all the month and 10.000 € on its last day, and 1 % on everything.
    const state = stateOf({
      accounts: [{ kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 100 }],
      transactions: [trade('2026-01-31', 10_000)],
      wealthSnapshots: [close('2026-01', { fund: value })],
    })
    expectTwr(state, 1, [0, pct])
  })

  it('perderlo todo un año no fija en −100 % los siguientes', () => {
    const state = stateOf({
      transactions: [trade('2025-01-10', 500), trade('2026-02-01', 1000)],
      wealthSnapshots: [
        close('2025-06', { fund: 500 }),
        close('2025-12', { fund: 0 }),
        close('2026-02', { fund: 1100 }),
      ],
    })
    expectTwr(state, 2, [0, 0, 10])
  })

  it('una apertura posterior a un cierre de su cuenta es dinero que entra', () => {
    const opening = trade('2026-02-01', 0, { side: 'opening', units: 50, unitPrice: 80 })
    const state = stateOf({
      transactions: [opening],
      wealthSnapshots: [close('2026-01', { fund: 1000 }), close('2026-02', { fund: 5000 })],
    })
    expectTwr(state, 2, [0, 0, 0])
  })

  it('una venta del mismo mes no descubre la compra que ya recoge una aportación', () => {
    const state = stateOf({
      transactions: [
        trade('2026-01-10', 2000),
        trade('2026-02-10', 300),
        trade('2026-02-20', -1000),
      ],
      contributions: [
        {
          id: 'c-02',
          date: '2026-02-28',
          amount: 300,
          portfolioDate: '2026-02-28',
          portfolioValue: 1300,
          flow: 300,
          flowAllocations: [{ accountId: 'fund', amount: 300 }],
          flowSource: 'allocations' as const,
          warnings: [],
        },
      ],
      wealthSnapshots: [close('2026-01', { fund: 2000 }), close('2026-02', { fund: 1300 })],
    })
    expectTwr(state, 2, [0, 0, 0])
  })

  it.each([
    {
      name: 'se queda en ella y no es una caída',
      marked: [],
      trades: [trade('2026-01-10', 1000)],
      allocations: [{ accountId: 'broker', amount: 500 }],
      closes: [{ fund: 1000 }, { fund: 1000 }],
    },
    {
      // The purchase explains the broker's 200 €, never the 100 € that went into the marked cash.
      name: 'su compra no tapa lo aportado a una cuenta marcada',
      marked: ['cash'],
      trades: [trade('2026-01-10', 1000), trade('2026-02-10', 200, { accountId: 'broker' })],
      allocations: [
        { accountId: 'broker', amount: 200 },
        { accountId: 'cash', amount: 100 },
      ],
      closes: [
        { fund: 1000, cash: 500 },
        { fund: 1200, cash: 600 },
      ],
    },
  ])('lo aportado a una cuenta sin marcar: $name', ({ marked, trades, allocations, closes }) => {
    const flow = allocations.reduce((sum, { amount }) => sum + amount, 0)
    const state = stateOf({
      accounts: [
        { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 9000 },
        { kind: 'cash', id: 'broker', name: 'MyInvestor', openingBalance: 0 },
        { kind: 'cash', id: 'cash', name: 'Efectivo', openingBalance: 500 },
        { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 0 },
      ],
      twrLiquidityAccountIds: marked,
      transactions: trades,
      contributions: [
        {
          id: 'c-02',
          date: '2026-02-10',
          amount: flow,
          portfolioDate: '2026-02-10',
          portfolioValue: 1000,
          flow,
          flowAllocations: allocations,
          flowSource: 'allocations',
          warnings: [],
        },
      ],
      wealthSnapshots: [close('2026-01', closes[0]), close('2026-02', closes[1])],
    })
    expectTwr(state, 2, [0, 0, 0])
  })
})
