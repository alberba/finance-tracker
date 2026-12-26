import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildGoalsViewModel } from '../../src/domain/goals/view-model'
import { buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { buildMonthlyReportViewModel } from '../../src/domain/monthly-report/view-model'
import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import { formatMoney } from '../../src/lib/format'
import type { Month } from '../../src/lib/month'
import { buildNeonDashboardViewModel } from '../../src/neon/dashboard/view-model'
import { wealthTimeline } from '../../src/neon/sections/wealth/evolution-range'
import { evolution, monthTotals } from '../../src/neon/sections/wealth/view-model'
import type { Instrument, Quote, State, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

// El saldo de una cuenta no se corta entre años (ADR 0013). Hoy es 1 de enero de 2027.
const TODAY = '2027-01-01'

const vwce: Instrument = {
  id: 'vwce',
  type: 'etf',
  symbol: 'VWCE',
  market: 'XETRA',
  currency: 'EUR',
  provider: 'yahoo',
  active: true,
}

const vwceAt120: Quote = {
  instrumentId: 'vwce',
  price: 120,
  currency: 'EUR',
  timestamp: '2027-01-01T10:00:00Z',
  fetchedAt: '2027-01-01T10:00:00Z',
  dataType: 'unknown',
  source: 'yahoo',
  status: 'fresh',
  isStale: false,
  previousClose: null,
  changePercent: null,
}

const move = (
  id: string,
  date: string,
  type: Transaction['type'],
  amount: number,
  extra: Partial<Transaction> = {},
): Transaction => ({
  id,
  date,
  month: Number(date.slice(5, 7)) as Month,
  type,
  accountId: 'bank',
  categoryId: null,
  description: id,
  amount,
  ...extra,
})

/** 10 títulos a 100 €, de lo que cotiza o de lo que no. */
const buy = (instrumentId: string) =>
  move('compra', '2026-01-10', 'investment', 1000, {
    destinationAccountId: 'broker',
    side: 'buy',
    units: 10,
    unitPrice: 100,
    instrumentId,
  })

const saving = (date: string, amount: number) =>
  move('ahorro', date, 'saving', amount, { destinationAccountId: 'savings' })

const close = (year: number, month: Month, balances: Record<string, number>) => ({
  id: `close-${year}-${month}`,
  year,
  month,
  balances,
})

/** Banco y ahorro con `openings` de saldo inicial (0 si no se dice). */
function household(overrides: Partial<State> = {}, openings: Record<string, number> = {}): State {
  const account = (id: string, kind: State['accounts'][number]['kind']) => ({
    id,
    kind,
    name: id,
    openingBalance: openings[id] ?? 0,
  })
  return makeState({
    year: 2027,
    currency: 'EUR',
    accounts: [
      account('bank', 'cash'),
      account('savings', 'cash'),
      account('broker', 'investment'),
      account('loan', 'liability'),
    ],
    categories: [],
    instruments: [vwce, { ...vwce, id: 'fund', symbol: 'FUND', provider: null }],
    quotes: { vwce: vwceAt120 },
    transactions: [],
    ...overrides,
  })
}

/** Lo que Patrimonio enseña de cada cuenta en un mes; la deuda, en negativo. */
function balances(state: State, year: number, month: Month): Record<string, number> {
  const { history } = buildWealthViewModel({ ...state, year }, month)
  const column = history.months.indexOf(month)
  return Object.fromEntries(
    history.rows
      .filter(({ kind }) => kind === 'item')
      .map(({ label, values }) => [label, values[column]]),
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(`${TODAY}T12:00:00`))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('el saldo de una cuenta al cambiar de año', () => {
  it.each([
    ['que no cotiza', 'fund', 5000],
    ['de VWCE, que cotiza a 120 €', 'vwce', 5200],
  ])(
    'el 1 de enero, una compra %s se cuenta una vez y todas las secciones dan lo mismo',
    (_, instrumentId, net) => {
      const state = household(
        {
          transactions: [buy(instrumentId)],
          wealthSnapshots: [close(2026, 12, { bank: 4000, broker: 1000 })],
          goals: [
            {
              id: 'g',
              key: 'short',
              categoryId: null,
              name: 'Colchón',
              targetYear: 2028,
              targetAmount: 9000,
            },
          ],
        },
        { bank: 5000 },
      )
      const investmentToday = buildInvestmentToday(state, { date: TODAY })
      const wealth = buildWealthViewModel(state, 1, 2027, investmentToday)
      const dashboard = buildNeonDashboardViewModel({
        state,
        pending: [],
        range: 'from-2026-12',
        today: TODAY,
        investmentToday,
      })
      // El informe es de hoy aunque la app siga en el año anterior.
      const report = buildMonthlyReportViewModel({
        state: { ...state, year: 2026 },
        period: { from: '2027-01-01', to: '2027-01-31' },
        filters: { search: '', types: [], accountIds: [] },
        today: TODAY,
        investmentToday,
      })
      const goals = buildGoalsViewModel(state, 1, new Date(), investmentToday)

      expect({
        patrimonio: monthTotals(wealth, 1).net,
        objetivos: goals.net.current,
        informe: report.position.net,
        dashboard: dashboard.wealth.value,
      }).toEqual({
        patrimonio: net,
        objetivos: net,
        informe: net,
        dashboard: formatMoney(net, 'EUR'),
      })
      // Los dos gráficos que cruzan el año parten del cierre de diciembre.
      expect(wealthTimeline(state, evolution(wealth), 2027).slice(-2)).toMatchObject([
        { year: 2026, month: 12, value: 5000 },
        { year: 2027, month: 1, value: net },
      ])
      expect(dashboard.wealth.chart.readings.map(({ value }) => value)).toEqual([
        formatMoney(5000, 'EUR'),
        formatMoney(net, 'EUR'),
      ])
    },
  )

  it('enero parte del cierre de diciembre, también en el saldo que propone al cerrarlo', () => {
    const state = household(
      {
        transactions: [
          move('nómina', '2026-12-05', 'income', 700),
          move('compra', '2027-01-01', 'expense', 50),
        ],
        wealthSnapshots: [close(2026, 12, { bank: 4000 }), close(2027, 1, { bank: 9000 })],
      },
      { bank: 5000 },
    )

    expect(buildWealthViewModel(state, 1).groups[0].rows[0]).toMatchObject({
      calculated: 3950,
      snapshot: 9000,
    })
  })

  it.each([
    ['0 suma los movimientos de todos los años', 0, 300, 250],
    ['distinto de 0 es el del comienzo del año activo', 1000, 1000, 950],
  ])('sin cierres, un saldo inicial %s', (_, bank, december, january) => {
    const state = household(
      {
        transactions: [
          move('nómina', '2026-12-05', 'income', 300),
          move('compra', '2027-01-01', 'expense', 50),
        ],
      },
      { bank },
    )

    expect(balances(state, 2027, 1).bank).toBe(january)
    expect(wealthTimeline(state, [], 2027).at(-1)).toMatchObject({ month: 12, value: december })
  })

  describe('con el saldo inicial del 1 de enero de 2026', () => {
    /** Se cobran 300 € en diciembre y se gastan 50 el 1 de enero. */
    const since2026 = (overrides: Partial<State> = {}) => {
      const state = household(
        {
          transactions: [
            move('nómina', '2026-12-05', 'income', 300),
            move('compra', '2027-01-01', 'expense', 50),
          ],
          ...overrides,
        },
        { bank: 1000, savings: 200, loan: 800 },
      )
      return {
        ...state,
        accounts: state.accounts.map((account) => ({ ...account, openingYear: 2026 })),
      }
    }

    it('sin cierres, el año nuevo no se deja fuera lo de 2026', () => {
      const state = since2026({ transactions: [...since2026().transactions, buy('fund')] })

      expect(balances(state, 2026, 12)).toMatchObject({ bank: 300, broker: 1000, loan: -800 })
      expect(balances(state, 2027, 1)).toMatchObject({ bank: 250, broker: 1000, loan: -800 })
    })

    it('cerrar por primera vez en enero de 2027 no cambia diciembre', () => {
      const state = since2026({ wealthSnapshots: [close(2027, 1, { bank: 1250 })] })

      expect(balances(state, 2026, 12).bank).toBe(1300)
      expect(buildWealthViewModel(state, 1).groups[0].rows[0].calculated).toBe(1250)
    })

    it('un cierre de un año anterior adelanta el comienzo', () => {
      const state = since2026({
        transactions: [move('nómina', '2025-12-05', 'income', 300)],
        wealthSnapshots: [close(2025, 11, { bank: 4000 })],
      })

      expect(balances(state, 2027, 1).bank).toBe(4300)
      expect(balances(state, 2025, 10).bank).toBe(1000)
    })
  })

  it('un ahorro de diciembre posterior al último cierre sigue en las dos cuentas', () => {
    const state = household(
      {
        transactions: [saving('2026-12-20', 400)],
        wealthSnapshots: [close(2026, 11, { bank: 3000, savings: 1000 })],
      },
      { bank: 5000, savings: 200 },
    )

    expect(balances(state, 2027, 1)).toMatchObject({ bank: 2600, savings: 1400 })
  })

  it('cada cuenta parte de su último cierre, aunque el de diciembre no las incluya todas', () => {
    const state = household(
      {
        transactions: [saving('2026-12-20', 400)],
        wealthSnapshots: [close(2026, 10, { savings: 1000 }), close(2026, 12, { bank: 2600 })],
      },
      { bank: 5000, savings: 200 },
    )

    expect(balances(state, 2027, 1)).toMatchObject({ bank: 2600, savings: 1400 })
  })

  it('una cuenta archivada y vaciada no recupera su saldo inicial', () => {
    const state = household(
      { wealthSnapshots: [close(2026, 12, { savings: 0 })] },
      { savings: 700 },
    )
    state.accounts[1].archived = true

    expect(balances(state, 2027, 1).savings).toBe(0)
  })

  it('un año pasado no lee los cierres ni los movimientos posteriores', () => {
    const state = household(
      {
        transactions: [
          move('nómina', '2025-07-05', 'income', 300),
          move('gasto', '2026-02-05', 'expense', 50),
        ],
        wealthSnapshots: [
          close(2025, 6, { bank: 2000, loan: 700 }),
          close(2026, 3, { bank: 9000, loan: 100 }),
        ],
      },
      { bank: 1000, loan: 800 },
    )

    expect(balances(state, 2025, 5)).toMatchObject({ bank: 1000, loan: -800 })
    expect(balances(state, 2025, 12)).toMatchObject({ bank: 2300, loan: -700 })
  })

  it('la liquidez que suma el TWR sigue la misma línea', () => {
    const state = household(
      {
        twrLiquidityAccountIds: ['bank'],
        transactions: [move('nómina', '2026-12-05', 'income', 300)],
        wealthSnapshots: [close(2026, 11, { bank: 4000 })],
      },
      { bank: 5000 },
    )

    const { valueSeries } = buildInvestmentDashboardViewModel(state, 1, 'twr')
    expect(valueSeries[0].values).toEqual([4300, 4300])
  })
})
