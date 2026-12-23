import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildGoalsViewModel } from '../../src/domain/goals/view-model'
import { buildPositionEvolution } from '../../src/domain/investment/position-evolution'
import { buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { buildMonthlyReportViewModel } from '../../src/domain/monthly-report/view-model'
import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import { formatMoney } from '../../src/lib/format'
import type { Month } from '../../src/lib/month'
import { buildNeonDashboardViewModel } from '../../src/neon/dashboard/view-model'
import { closingEdits, holdings, monthTotals } from '../../src/neon/sections/wealth/view-model'
import type { Instrument, Quote, State, Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useWealthStore } from '../../src/stores/wealth'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

// La inversión del mes en curso a mercado (#503, ADR 0013). Hoy es 20 de marzo de 2026.
const TODAY = '2026-03-20'

const instrument = (id: string): Instrument => ({
  id,
  type: 'etf',
  symbol: id.toUpperCase(),
  market: 'XETRA',
  currency: 'EUR',
  provider: 'yahoo',
  active: true,
})

const quote = (instrumentId: string, price: number, status: Quote['status'] = 'fresh'): Quote => ({
  instrumentId,
  price,
  currency: 'EUR',
  timestamp: '2026-03-20T10:00:00Z',
  fetchedAt: '2026-03-20T10:00:00Z',
  dataType: 'unknown',
  source: 'yahoo',
  status,
  isStale: status !== 'fresh',
  previousClose: null,
  changePercent: null,
})

function trade(
  id: string,
  date: string,
  instrumentId: string,
  units: number,
  unitPrice: number,
  side: 'buy' | 'sell' | 'opening' = 'buy',
): Transaction {
  const total = units * unitPrice
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'bank',
    destinationAccountId: 'broker',
    categoryId: null,
    description: id,
    amount: side === 'opening' ? 0 : side === 'sell' ? -total : total,
    side,
    units,
    unitPrice,
    instrumentId,
  }
}

/** 10 títulos de VWCE comprados a 100 € en enero, que hoy cotizan a 120 €. */
function portfolio(overrides: Partial<State> = {}, openingBalance = 0): State {
  return makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 3000 },
      { kind: 'investment', id: 'broker', name: 'Fondos', openingBalance },
      { kind: 'liability', id: 'loan', name: 'Préstamo', openingBalance: 500 },
    ],
    categories: [],
    instruments: [instrument('vwce'), instrument('fund'), instrument('gold')],
    quotes: { vwce: quote('vwce', 120) },
    transactions: [trade('t1', '2026-01-10', 'vwce', 10, 100)],
    ...overrides,
  })
}

const close = (month: Month, value: number, year = 2026) => ({
  id: `close-${year}-${month}`,
  year,
  month,
  balances: { broker: value },
})

const brokerToday = (state: State, date = TODAY) =>
  buildInvestmentToday(state, { date }).accounts.get('broker')!

const cover = (state: State, month: Month, date = TODAY) =>
  buildInvestmentDashboardViewModel(state, month, 'simple', buildInvestmentToday(state, { date }))

describe('la inversión del mes en curso, a mercado', () => {
  it('10 títulos a 100 € que cotizan a 120 € valen 1.200 € y ganan un 20 % en toda la portada', () => {
    const vm = cover(portfolio(), 3)

    expect(vm).toMatchObject({ portfolioValue: 1200, investedCapital: 1000, gain: 200 })
    expect(vm.displayReturn).toBeCloseTo(20)
    expect(vm.accounts[0]).toMatchObject({ value: 1200, gain: 200, weight: 100 })
    expect(vm.positions[0]).toMatchObject({ value: 1200, gain: 200, priced: true })
    // Solo el último punto es de mercado: los meses anteriores siguen con lo aportado.
    expect(vm.valueSeries[0].values).toEqual([0, 1000, 1000, 1200])
    expect(vm.accounts[0].evolution.map((point) => point.value)).toEqual([0, 1000, 1000, 1200])
  })

  it('Inversión, Dashboard, Patrimonio, Objetivos y el informe dan la misma cifra aunque el mes esté cerrado', () => {
    const state = portfolio({
      wealthSnapshots: [close(3, 1050)],
      goals: [
        {
          id: 'g',
          key: 'short',
          categoryId: null,
          name: 'Colchón',
          targetYear: 2026,
          targetAmount: 9000,
        },
      ],
    })
    const investmentToday = buildInvestmentToday(state, { date: TODAY })
    const wealth = buildWealthViewModel(state, 3, 2026, investmentToday)
    const goals = buildGoalsViewModel(state, 3, new Date(2026, 2, 20), investmentToday)
    const dashboard = buildNeonDashboardViewModel({
      state,
      pending: [],
      range: '1a',
      today: TODAY,
      investmentToday,
    })
    const report = buildMonthlyReportViewModel({
      state,
      period: { from: '2026-02-01', to: '2026-02-28' },
      filters: { search: '', types: [], accountIds: [] },
      today: TODAY,
      investmentToday,
    })

    // Neto: 2.000 € que quedan en el banco, 1.200 € de inversión y 500 € de deuda.
    expect(cover(state, 3).portfolioValue).toBe(1200)
    expect(monthTotals(wealth, 3)).toMatchObject({ investment: 1200, net: 2700 })
    expect(holdings(wealth, 3)[1].total).toBe(formatMoney(1200))
    expect(dashboard.investments.value).toBe(formatMoney(1200))
    expect(dashboard.wealth.value).toBe(formatMoney(2700))
    expect(dashboard.goals[0].width).toBeCloseTo((2700 / 9000) * 100, 1)
    expect(goals.net.current).toBe(2700)
    expect(goals.investment.rows.map((row) => row.current)).toEqual([1200, 1200, 0])
    expect(report.position).toMatchObject({ investment: 1200, net: 2700 })
  })

  it('un cierre guardado manda en su mes cuando deja de ser el mes en curso', () => {
    const state = portfolio({ wealthSnapshots: [close(3, 1050)] })

    expect(cover(state, 3).portfolioValue).toBe(1200)
    const april = cover(state, 4, '2026-04-02')
    expect(april.valueSeries[0].values).toEqual([0, 1000, 1000, 1050, 1200])
    expect(cover(state, 3, '2026-04-02')).toMatchObject({ portfolioValue: 1050, gain: 50 })
  })

  it('un año pasado no usa la cotización de hoy', () => {
    const state = portfolio({
      year: 2025,
      transactions: [trade('t1', '2025-01-10', 'vwce', 10, 100)],
      wealthSnapshots: [close(12, 1080, 2025)],
    })

    const vm = cover(state, 12, '2026-12-20')
    expect(vm.portfolioValue).toBe(1080)
    expect(vm.positions[0]).toMatchObject({ value: 1080, priced: false })
  })
})

describe('evolución de una posición', () => {
  it('acaba en el valor de hoy que enseña la posición, no en el último cierre mensual', () => {
    const state = portfolio()

    const [line] = buildPositionEvolution(
      state,
      'broker',
      3,
      { vwce: { closes: [90, 100, 105, 110], currency: 'EUR' } },
      brokerToday(state).positions,
    )
    expect(line).toMatchObject({ values: [0, 1000, 1050, 1200], priced: true })
  })
})

describe('sin cotización de hoy', () => {
  it('una cotización atrasada sigue valorando la cartera', () => {
    const state = portfolio({ quotes: { vwce: quote('vwce', 120, 'stale') } })

    expect(cover(state, 3).displayReturn).toBeCloseTo(20)
  })

  it('una cuenta sin ninguna cotización vale su último cierre más lo aportado después', () => {
    const state = portfolio({
      quotes: { vwce: quote('vwce', 0, 'unavailable') },
      wealthSnapshots: [close(2, 1100)],
      transactions: [
        trade('t1', '2026-01-10', 'vwce', 10, 100),
        trade('t2', '2026-03-05', 'fund', 1, 300),
      ],
    })

    const account = brokerToday(state)
    expect(account).toMatchObject({ value: 1400, quoted: false })
    expect(account.positions.map((position) => position.value)).toEqual([1100, 300])
  })
})

describe('cuenta mixta', () => {
  // VWCE (cotiza) costó 1.000 €, el fondo 600 € y hay 400 € sin instrumento. Cerró febrero en 2.200 €.
  const mixed = (price: number, extra: Transaction[] = []) =>
    brokerToday(
      portfolio(
        {
          quotes: { vwce: quote('vwce', price) },
          transactions: [
            trade('t1', '2026-01-10', 'vwce', 10, 100),
            trade('t2', '2026-01-12', 'fund', 6, 100),
            ...extra,
          ],
          wealthSnapshots: [close(2, 2200)],
        },
        400,
      ),
    )
  const parts = ({ positions, other }: ReturnType<typeof mixed>) => ({
    fund: positions.find((position) => position.instrumentId === 'fund')!.value,
    other: other.value,
  })

  it('lo que no cotiza conserva su parte del cierre por mucho que suba lo que cotiza', () => {
    // 2.200 € × 600/2.000 y × 400/2.000.
    const own = { fund: 660, other: 440 }

    expect(parts(mixed(120))).toEqual(own)
    expect(mixed(120).value).toBe(2300)
    expect(parts(mixed(500))).toEqual(own)
    expect(mixed(500).value).toBe(6100)
  })

  it('operar con lo que cotiza después del cierre no cambia lo demás, y comprar lo demás suma su coste', () => {
    const traded = mixed(120, [
      trade('t3', '2026-03-02', 'gold', 1, 1000),
      trade('t4', '2026-03-09', 'gold', 1, 1800, 'sell'),
      trade('t5', '2026-03-10', 'vwce', 5, 110),
      trade('t6', '2026-03-11', 'fund', 1, 100),
    ])

    expect(parts(traded)).toEqual({ fund: 760, other: 440 })
    expect(traded.value).toBe(15 * 120 + 760 + 440)
  })

  it('una apertura que ya está en el saldo inicial no cuenta dos veces', () => {
    const state = portfolio(
      { transactions: [trade('t1', '2026-02-10', 'vwce', 10, 100, 'opening')] },
      1150,
    )

    // 1.000 € del saldo inicial son los títulos; los otros 150 €, dinero sin instrumento.
    expect(brokerToday(state)).toMatchObject({ value: 1350, other: { value: 150 } })
  })

  it('cuenta los títulos comprados otro año en un mes posterior al actual', () => {
    const state = portfolio({ transactions: [trade('t1', '2025-11-10', 'vwce', 10, 100)] }, 1000)

    expect(brokerToday(state).value).toBe(1200)
  })
})

describe('cerrar el mes en Patrimonio', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-20T12:00:00'))
    setActivePinia(createTestPinia())
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('guarda el saldo que enseña el campo, no el valor de mercado', () => {
    const state = portfolio()
    useFinancialStateStore().replaceState(state)
    const atMarket = buildWealthViewModel(
      state,
      3,
      2026,
      buildInvestmentToday(state, { date: TODAY }),
    )

    for (const { groups } of [useWealthStore().viewModel, atMarket]) {
      expect(closingEdits(groups, () => undefined)).toContainEqual({ id: 'broker', value: 1000 })
    }
  })
})
