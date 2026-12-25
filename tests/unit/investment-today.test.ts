import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildGoalsViewModel } from '../../src/domain/goals/view-model'
import { buildPositionEvolution } from '../../src/domain/investment/position-evolution'
import { buildCloseProposals, buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { buildMonthlyReportViewModel } from '../../src/domain/monthly-report/view-model'
import { buildWealthViewModel } from '../../src/domain/wealth/view-model'
import { formatMoney } from '../../src/lib/format'
import type { Month } from '../../src/lib/month'
import type { CloseParts } from '../../src/lib/wealth-snapshots'
import { buildNeonDashboardViewModel } from '../../src/neon/dashboard/view-model'
import { wealthTimeline } from '../../src/neon/sections/wealth/evolution-range'
import { closingEdits, holdings, monthTotals } from '../../src/neon/sections/wealth/view-model'
import type { Instrument, Quote, State, Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useMarketStore } from '../../src/stores/market'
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

  it('la TWR del mes en curso usa el valor de hoy y coincide con la simple sin más compras', () => {
    // 1.000 € on 10 January, 1.050 € at the February close and 1.200 € today.
    const twr = (wealthSnapshots: State['wealthSnapshots'], transactions?: Transaction[]) => {
      const state = portfolio({ wealthSnapshots, ...(transactions && { transactions }) })
      const today = buildInvestmentToday(state, { date: TODAY })
      return buildInvestmentDashboardViewModel(state, 3, 'twr', today)
    }

    expect(twr([close(2, 1050)]).percentSeries[0].values.map(Math.round)).toEqual([0, 0, 5, 20])
    // A close of the month in course gives way to the market, as in the rest of the cover.
    expect(twr([close(2, 1050), close(3, 1050)]).displayReturn).toBeCloseTo(20, 6)
    // 10 more at 100 € on 10 March are 10 of the 20 days gone: 350 € on 1.050 + 500 €.
    const bought = twr(
      [close(2, 1050)],
      [trade('t1', '2026-01-10', 'vwce', 10, 100), trade('t2', '2026-03-10', 'vwce', 10, 100)],
    )
    expect(bought.displayReturn).toBeCloseTo((1.05 * (1 + 350 / 1550) - 1) * 100, 6)
  })

  it('una apertura sin cierre todavía entra en la TWR con lo que costó', () => {
    const accounts: State['accounts'] = [
      { kind: 'investment', id: 'fund', name: 'Plan', openingBalance: 0 },
      { kind: 'investment', id: 'broker', name: 'Fondos', openingBalance: 0 },
    ]
    const state = portfolio({
      accounts,
      transactions: [
        { ...trade('plan', '2026-01-10', 'gold', 10, 100), destinationAccountId: 'fund' },
        trade('open', '2026-03-05', 'vwce', 50, 80, 'opening'),
      ],
      wealthSnapshots: [{ id: 'feb', year: 2026, month: 2, balances: { fund: 1000 } }],
    })
    const vm = buildInvestmentDashboardViewModel(
      state,
      3,
      'twr',
      buildInvestmentToday(state, { date: TODAY }),
    )
    // The plan is still worth 1.000 €; the opening, 50 × 120 €: 2.000 € won on 1.000 € and
    // the 4.000 € it cost for 15 of 20 days.
    expect(vm.portfolioValue).toBe(7000)
    expect(vm.displayReturn).toBeCloseTo(50, 6)
  })

  it('el cierre se reparte por lo que costó lo que se tiene, sin lo que ya se vendió entero', () => {
    // Held at the February close: 10 fund that cost 3.000 € and 10 VWCE that cost 1.000 €.
    // The fund is 3/4 of the 4.400 € of the close; the 10 bought at 100 € are gone.
    const state = portfolio({
      transactions: [
        trade('again', '2026-02-10', 'fund', 10, 300),
        trade('first', '2026-01-10', 'fund', 10, 100),
        trade('out', '2026-01-20', 'fund', 10, 100, 'sell'),
        trade('vwce', '2026-01-10', 'vwce', 10, 100),
      ],
      wealthSnapshots: [close(2, 4400)],
    })

    const fund = brokerToday(state).positions.find((position) => position.instrumentId === 'fund')
    expect(fund?.value).toBe(3300)
  })

  it('una venta parcial también se lleva su parte del coste con el que se reparte el cierre', () => {
    // The fund left: 5 at 100 € and 5 at 300 €, 2.000 €; VWCE, 1.000 €. 2/3 of 3.300 €.
    const state = portfolio({
      transactions: [
        trade('first', '2026-01-10', 'fund', 10, 100),
        trade('part', '2026-01-20', 'fund', 5, 100, 'sell'),
        trade('again', '2026-02-10', 'fund', 5, 300),
        trade('vwce', '2026-01-10', 'vwce', 10, 100),
      ],
      wealthSnapshots: [close(2, 3300)],
    })

    const fund = brokerToday(state).positions.find((position) => position.instrumentId === 'fund')
    expect(fund?.value).toBe(2200)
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
    expect(holdings(wealth, 3)[1].total).toBe(formatMoney(1200, 'EUR'))
    expect(dashboard.investments.value).toBe(formatMoney(1200, 'EUR'))
    expect(dashboard.wealth.value).toBe(formatMoney(2700, 'EUR'))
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

describe('evolución de una posición sin cotización', () => {
  it('también acaba en el valor de hoy', () => {
    const state = portfolio({
      transactions: [
        trade('t1', '2026-01-10', 'vwce', 10, 100),
        trade('t2', '2026-01-12', 'fund', 6, 100),
      ],
    })
    const lines = buildPositionEvolution(
      state,
      'broker',
      3,
      { vwce: { closes: [90, 100, 105, 110], currency: 'EUR' } },
      brokerToday(state).positions,
    )

    expect(lines.find(({ instrumentId }) => instrumentId === 'fund')?.values.at(-1)).toBe(600)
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

  it('sin movimientos desde el cierre vale justo el cierre, aunque sus partes se redondeen', () => {
    // Las partes son 1.446,666… y dos de 206,666…: redondeadas suman 1.860,01 €.
    const state = portfolio(
      {
        transactions: [
          trade('t1', '2026-02-10', 'fund', 1, 100),
          trade('t2', '2026-02-11', 'gold', 1, 100),
        ],
        wealthSnapshots: [close(4, 1860)],
      },
      700,
    )

    expect(brokerToday(state, '2026-05-20').value).toBe(1860)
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
      expect(closingEdits(groups, () => undefined)).toContainEqual({
        id: 'broker',
        value: 1000,
        filled: true,
      })
    }
  })
})

describe('una cuenta que ha vendido sin que nada haya cotizado', () => {
  const buy = (units: number) => trade('buy', '2026-01-10', 'vwce', units, 100)
  const sell = (units: number, price: number) =>
    trade('sell', '2026-03-10', 'vwce', units, price, 'sell')
  const other = trade('open', '2026-01-01', 'gold', 10, 80, 'opening')
  /** 10 títulos comprados por 1.005 € y vendidos en dos veces por 1.795 €. */
  const soldAll = [
    { ...buy(10), amount: 1005 },
    { ...trade('s1', '2026-02-10', 'vwce', 4, 150, 'sell'), amount: -598 },
    { ...trade('s2', '2026-03-10', 'vwce', 6, 200, 'sell'), amount: -1197 },
  ]
  const unsourced = (
    transactions: Transaction[],
    openingBalance: number,
    wealthSnapshots: State['wealthSnapshots'] = [],
  ) =>
    portfolio(
      {
        instruments: [instrument('vwce'), instrument('gold')].map((item) => ({
          ...item,
          provider: undefined,
        })),
        quotes: {},
        transactions,
        wealthSnapshots,
      },
      openingBalance,
    )

  /** What every section says today and what the close would keep. */
  function sections(state: State) {
    const investmentToday = buildInvestmentToday(state, { date: TODAY })
    const wealth = buildWealthViewModel(state, 3, 2026, investmentToday)
    const { investments } = buildNeonDashboardViewModel({
      state,
      pending: [],
      range: '1a',
      today: TODAY,
      investmentToday,
    })
    const [proposal] = buildCloseProposals(state, 3, { unitPrices: {} })
    const { positions, other } = investmentToday.accounts.get('broker')!
    return {
      investment: cover(state, 3).portfolioValue,
      parts: positions.reduce((total, { value }) => total + value, other.value),
      wealth: monthTotals(wealth, 3).investment,
      dashboard: investments.value,
      close: proposal.value ?? wealth.groups[1].rows[0].calculated,
    }
  }
  const all = (value: number) => ({
    investment: value,
    parts: value,
    wealth: value,
    dashboard: formatMoney(value, 'EUR'),
    close: value,
  })

  it.each([
    ['todo lo apuntado, con ganancia', soldAll, 0, [], 0],
    ['una parte, por más de lo que costó todo', [buy(10), sell(6, 200)], 0, [], 400],
    ['lo comprado aparte del saldo inicial', [buy(10), sell(9, 300)], 5000, [], 5100],
    ['títulos sin apuntar, tras un cierre', [sell(10, 200)], 0, [close(2, 5000)], 3000],
    ['títulos sin apuntar, con apertura de otro', [other, sell(10, 200)], 5000, [], 3000],
    ['títulos sin apuntar, del saldo inicial', [sell(44, 10)], 5000, [], 4560],
    ['títulos sin apuntar, por más del saldo', [sell(10, 200)], 1500, [], 0],
    ['más de lo apuntado', [buy(10), sell(20, 200)], 5000, [], 3000],
    ['antes de comprar más', [sell(5, 200), { ...buy(10), date: '2026-03-15' }], 5000, [], 5000],
    [
      'el año anterior más de lo apuntado',
      [{ ...sell(10, 200), date: '2025-03-10' }, buy(10)],
      5000,
      [],
      6000,
    ],
    ['por más del cierre', [sell(10, 200)], 0, [close(2, 500)], 0],
  ])('vende %s: todas las secciones dan lo mismo', (_, transactions, balance, closes, value) => {
    expect(sections(unsourced(transactions, balance, closes))).toEqual(all(value))
  })

  it('tras un cierre vale lo que queda de él, pero sin títulos se cierra a 0', () => {
    const state = unsourced([buy(10), sell(10, 120)], 0, [close(2, 5000)])

    expect(sections(state)).toEqual({ ...all(3800), close: 0 })
  })

  it('lo que queda vale lo que costó, y el dinero sin instrumento sigue aparte', () => {
    expect(brokerToday(unsourced([buy(10), sell(9, 300)], 5000))).toMatchObject({
      positions: [{ value: 100 }],
      other: { value: 5000, invested: 5000 },
    })
  })

  it('con fuente de precio también sale del saldo inicial, y lo que no cotiza conserva lo suyo', () => {
    const state = portfolio(
      {
        instruments: [{ ...instrument('vwce') }, { ...instrument('gold'), provider: undefined }],
        transactions: [{ ...buy(5), instrumentId: 'gold' }, sell(10, 200)],
        quotes: {},
      },
      5000,
    )

    expect(brokerToday(state).value).toBe(3500)
  })
})

describe('una cuenta sin cierres que mezcla lo que cotiza y lo que no', () => {
  const plan = (
    id: string,
    date: string,
    units: number,
    price: number,
    side?: 'sell' | 'opening',
  ) => trade(id, date, 'plan', units, price, side)
  const bought = plan('p1', '2026-01-10', 10, 100)
  const untitled = (amount: number) => ({
    ...trade('u1', '2026-01-11', '', 0, 0),
    amount,
    instrumentId: undefined,
  })

  /** Lo que valen hoy el plan, lo que no tiene instrumento y la cuenta, en todas las secciones. */
  function read(transactions: Transaction[], openingBalance: number, quotes: State['quotes']) {
    const state = portfolio(
      {
        instruments: [{ ...instrument('plan'), provider: undefined }, instrument('etf')],
        transactions,
        quotes,
      },
      openingBalance,
    )
    const investmentToday = buildInvestmentToday(state, { date: TODAY })
    const { positions, other, value } = investmentToday.accounts.get('broker')!
    const wealth = buildWealthViewModel(state, 3, 2026, investmentToday)
    const vm = cover(state, 3)
    const { investments } = buildNeonDashboardViewModel({
      state,
      pending: [],
      range: '1a',
      today: TODAY,
      investmentToday,
    })
    const totals = monthTotals(wealth, 3)
    expect(vm.portfolioValue).toBe(value)
    expect(totals.investment).toBe(value)
    expect(investments.value).toBe(formatMoney(value, 'EUR'))
    expect(vm.gain).toBe(value - vm.investedCapital)
    const [proposal] = buildCloseProposals(state, 3, {
      unitPrices: quotes.etf ? { etf: { amount: 100, doubtful: false } } : {},
    })
    return {
      plan: positions.find(({ instrumentId }) => instrumentId === 'plan')?.value ?? 0,
      planGain: positions.find(({ instrumentId }) => instrumentId === 'plan')?.gain ?? 0,
      other: other.value,
      value,
      net: totals.net,
      gain: vm.gain,
      close: proposal.value,
    }
  }

  it.each([
    ['tras vender una parte', [bought, plan('p2', '2026-03-05', 5, 150, 'sell')], 0, 500, 0],
    [
      'tras venderlo todo y recomprar',
      [bought, plan('p2', '2026-02-05', 10, 150, 'sell'), plan('p3', '2026-03-05', 5, 120)],
      0,
      600,
      0,
    ],
    [
      'con saldo inicial en dinero',
      [bought, plan('p2', '2026-03-05', 5, 150, 'sell')],
      400,
      500,
      400,
    ],
    [
      'con saldo inicial explicado por una apertura',
      [plan('p0', '2026-01-01', 10, 80, 'opening'), plan('p2', '2026-03-05', 5, 150, 'sell')],
      900,
      450,
      0,
    ],
    [
      'con títulos sin apuntar, del saldo inicial',
      [plan('p2', '2026-03-05', 5, 150, 'sell')],
      1000,
      0,
      250,
    ],
    ['con dinero retirado sin instrumento', [bought, untitled(-200)], 0, 800, 0],
  ])('%s, comprar lo que cotiza solo suma lo comprado', (_, transactions, balance, own, other) => {
    const buyEtf = trade('e1', '2026-03-10', 'etf', 1, 100)
    const before = read(transactions, balance, {})
    const after = read([...transactions, buyEtf], balance, { etf: quote('etf', 100) })
    // La cotización aún no ha llegado: vale lo que costó.
    const waiting = read([...transactions, buyEtf], balance, {})

    expect(before).toMatchObject({ plan: own, other, value: own + other })
    expect(after).toEqual({
      ...before,
      value: before.value + 100,
      close: before.value + 100,
    })
    expect(waiting).toEqual({ ...after, close: null })
  })

  it.each([
    [
      'lo que cotiza ya vendido',
      [
        bought,
        plan('p2', '2026-03-05', 5, 150, 'sell'),
        trade('e1', '2026-03-10', 'etf', 1, 100),
        trade('e2', '2026-03-11', 'etf', 1, 100, 'sell'),
      ],
      500,
    ],
    [
      'lo que no cotiza vendido con mucha ganancia y recomprado',
      [
        bought,
        plan('p2', '2026-02-05', 10, 300, 'sell'),
        plan('p3', '2026-03-05', 5, 120),
        trade('e1', '2026-03-10', 'etf', 1, 100),
        trade('e2', '2026-03-11', 'etf', 1, 100, 'sell'),
      ],
      600,
    ],
    [
      'lo que cotiza aún sin precio',
      [bought, plan('p2', '2026-03-05', 5, 150, 'sell'), trade('e1', '2026-03-10', 'etf', 1, 100)],
      600,
    ],
  ])('con %s, cerrar con el campo vacío guarda el valor de hoy', (_, transactions, value) => {
    const state = portfolio({
      instruments: [{ ...instrument('plan'), provider: undefined }, instrument('etf')],
      quotes: {},
      transactions,
    })
    const investmentToday = buildInvestmentToday(state, { date: TODAY })
    const { groups } = buildWealthViewModel(state, 3, 2026, investmentToday)
    const saved = closingEdits(groups, () => undefined)!.find(({ id }) => id === 'broker')!.value!

    expect(brokerToday(state).value).toBe(value)
    expect(saved).toBe(value)
    expect(brokerToday({ ...state, wealthSnapshots: [close(3, saved)] }).value).toBe(value)
  })

  it('con un cierre anterior, lo que no cotiza sigue saliendo del cierre', () => {
    const state = portfolio({
      instruments: [{ ...instrument('plan'), provider: undefined }, instrument('etf')],
      quotes: { etf: quote('etf', 100) },
      transactions: [
        bought,
        plan('p2', '2026-03-05', 5, 150, 'sell'),
        trade('e1', '2026-03-10', 'etf', 1, 100),
      ],
      wealthSnapshots: [close(2, 1000)],
    })

    expect(brokerToday(state).value).toBe(1000 - 750 + 100)
  })
})

describe('la lista «Lo que tienes» de un año pasado sin cerrar', () => {
  it.each([
    ['vende una parte de lo que cotiza', 'vwce', 5, 250],
    ['vende todo lo que cotiza', 'vwce', 10, -500],
    ['vende una parte de lo que no cotiza', 'plan', 5, 250],
  ])('%s: cuadra con el total', (_, id, sold, value) => {
    const state = portfolio({
      year: 2025,
      instruments: [instrument('vwce'), { ...instrument('plan'), provider: undefined }],
      transactions: [
        trade('t1', '2025-01-10', id, 10, 100),
        trade('t2', '2025-03-10', id, sold, 150, 'sell'),
      ],
    })
    const wealth = buildWealthViewModel(
      state,
      12,
      2025,
      buildInvestmentToday(state, { date: TODAY }),
    )

    expect(monthTotals(wealth, 12).investment).toBe(value)
    expect(holdings(wealth, 12)[1]).toMatchObject({
      total: formatMoney(value, 'EUR'),
      rows: [{ amount: value }],
    })
  })
})

describe('vender lo que cotiza y nunca se apuntó', () => {
  const plan = trade('p1', '2026-01-10', 'plan', 10, 100)
  const sold = (units: number) => trade('s1', '2026-03-10', 'etf', units, 200, 'sell')
  const untracked = (
    transactions: Transaction[],
    openingBalance: number,
    wealthSnapshots: State['wealthSnapshots'] = [],
  ) =>
    brokerToday(
      portfolio(
        {
          instruments: [{ ...instrument('plan'), provider: undefined }, instrument('etf')],
          quotes: { etf: quote('etf', 200) },
          transactions,
          wealthSnapshots,
        },
        openingBalance,
      ),
    )

  it.each([
    ['del saldo inicial', [sold(10)], 5000, [], 3000],
    ['por más del saldo, sin tocar lo demás', [plan, sold(10)], 1500, [], 1000],
    ['de la parte de un cierre sin instrumento', [plan, sold(10)], 4000, [close(2, 5000)], 3000],
    [
      'solo los que no estaban apuntados',
      [trade('e1', '2026-01-10', 'etf', 10, 100), sold(15)],
      5000,
      [],
      4000,
    ],
    [
      'hasta que una compra los tapa',
      [sold(10), trade('e2', '2026-03-15', 'etf', 10, 200)],
      5000,
      [],
      5000,
    ],
    [
      'y una compra más cara no devuelve de más',
      [sold(10), trade('e2', '2026-03-15', 'etf', 10, 300)],
      5000,
      [],
      5000,
    ],
    [
      'nada si una apertura explica el saldo',
      [{ ...plan, amount: 0, side: 'opening' as const }, sold(10)],
      5000,
      [],
      5000,
    ],
  ])('resta lo cobrado %s', (_, transactions, balance, closes, value) => {
    expect(untracked(transactions, balance, closes).value).toBe(value)
  })

  it('comprar y vender el mismo día no es vender sin apuntar', () => {
    const day = '2026-03-10'
    const sameDay = [trade('e1', day, 'etf', 10, 100), trade('e2', day, 'etf', 10, 110, 'sell')]

    expect(untracked(sameDay, 5000).value).toBe(5000)
  })

  it('lo cobrado también deja de contar como puesto sin instrumento', () => {
    expect(untracked([plan, sold(10)], 4000, [close(2, 5000)]).other).toMatchObject({
      invested: 2000,
      value: 2000,
    })
  })
})

describe('un cierre que guarda qué tenía la cuenta', () => {
  // 10 PLAN y 10 ETF comprados a 100 €; el ETF cotiza a 200 €.
  const mixed = (quotes: Record<string, number>, overrides: Partial<State> = {}) =>
    portfolio({
      instruments: [
        { ...instrument('plan'), provider: undefined },
        instrument('etf'),
        instrument('other'),
      ],
      quotes: Object.fromEntries(
        Object.entries(quotes).map(([id, price]) => [id, quote(id, price)]),
      ),
      transactions: [
        trade('p1', '2026-01-10', 'plan', 10, 100),
        trade('e1', '2026-01-10', 'etf', 10, 100),
      ],
      ...overrides,
    })
  const [proposal] = buildCloseProposals(mixed({ etf: 200 }), 3, {
    unitPrices: { etf: { amount: 200, doubtful: false } },
  })
  const closedAt = (value: number, parts: CloseParts = proposal.parts) => ({
    wealthSnapshots: [{ ...close(3, value), parts: { broker: parts } }],
  })
  const worth = (state: State) => {
    const { value, positions } = brokerToday(state)
    return {
      value,
      ...Object.fromEntries(positions.map((item) => [item.instrumentId, item.value])),
    }
  }

  it.each([
    ['tras guardar', { etf: 200 }, 3000, { value: 3000, etf: 2000, plan: 1000 }],
    ['si lo que cotiza sube después', { etf: 250 }, 3000, { value: 3500, etf: 2500, plan: 1000 }],
    ['en un dispositivo sin cotizaciones', {}, 3000, { value: 3000, etf: 2000, plan: 1000 }],
    ['con otro saldo escrito a mano', { etf: 200 }, 3300, { value: 3300, etf: 2000, plan: 1300 }],
    ['con un saldo menor que lo cotizado', { etf: 200 }, 1500, { value: 2000, etf: 2000, plan: 0 }],
  ])('deja a lo que no cotiza el resto %s', (_, quotes, saved, expected) => {
    expect(worth(mixed(quotes, closedAt(saved)))).toEqual(expected)
  })

  it('no se reparte con lo que se compra después en el mismo mes, que vale lo que costó', () => {
    const state = mixed({ etf: 200 }, closedAt(3000))
    state.transactions.push(trade('o1', '2026-03-18', 'other', 5, 200))

    expect(worth(state)).toEqual({ value: 4000, etf: 2000, plan: 1000, other: 1000 })
  })

  it('un saldo menor que lo cotizado no resta de lo que se compra después', () => {
    const state = mixed({ etf: 200 }, closedAt(1500))
    state.wealthSnapshots[0].month = 2
    state.transactions.push(trade('p2', '2026-03-18', 'plan', 1, 100))

    expect(worth(state)).toEqual({ value: 2100, etf: 2000, plan: 100 })
  })

  it('si todo tenía precio, un saldo mayor escrito a mano no crea dinero sin instrumento', () => {
    const state = mixed({ etf: 200 }, closedAt(2500, { holdings: { etf: 2000 } }))
    state.transactions = [trade('e1', '2026-01-10', 'etf', 10, 100)]

    expect(worth(state)).toEqual({ value: 2000, etf: 2000 })
  })

  // Enero cerrado en 5.000 € sin nada apuntado, y 10 ETF comprados en febrero.
  const withCash = (closes: State['wealthSnapshots'] = []) =>
    mixed(
      { etf: 200 },
      {
        transactions: [trade('e1', '2026-02-10', 'etf', 10, 100)],
        wealthSnapshots: [close(1, 5000), ...closes],
      },
    )

  it.each([
    ['el propuesto', 7000, 5000],
    ['uno mayor', 7300, 5300],
    ['uno menor', 6800, 4800],
  ])('conserva el dinero sin instrumento al guardar %s', (_, saved, other) => {
    const [{ value, parts }] = buildCloseProposals(withCash(), 3, {
      unitPrices: { etf: { amount: 200, doubtful: false } },
    })
    expect({ value, parts }).toEqual({
      value: 7000,
      parts: {
        holdings: { etf: 2000 },
        other: 5000,
        before: { etf: { units: 10, cost: 1000 } },
      },
    })

    const today = brokerToday(withCash(closedAt(saved, parts).wealthSnapshots))
    expect({ value: today.value, other: today.other.value }).toEqual({ value: saved, other })
  })

  it.each([
    ['con valor lo conserva', 1000, { plan: 1300, other: 1000 }],
    ['sin valor conocido entra en el reparto', null, { plan: 1150, other: 1150 }],
  ])('el dinero sin instrumento %s', (_, other, expected) => {
    const state = mixed(
      { etf: 200 },
      closedAt(4300, { holdings: { etf: 2000, plan: null }, other }),
    )
    state.accounts.find(({ id }) => id === 'broker')!.openingBalance = 1000

    const today = brokerToday(state)
    expect({
      plan: today.positions.find(({ instrumentId }) => instrumentId === 'plan')!.value,
      other: today.other.value,
    }).toEqual(expected)
  })

  // Febrero cerrado con estas partes; PLAN no cotiza, ETF vale 200 € y OTHER, 100 €.
  const febClosed = (
    saved: number,
    parts: CloseParts,
    transactions: Transaction[],
    openingBalance: number,
  ) => {
    const state = mixed(
      { etf: 200, other: 100 },
      { transactions, wealthSnapshots: [{ ...close(2, saved), parts: { broker: parts } }] },
    )
    state.accounts.find(({ id }) => id === 'broker')!.openingBalance = openingBalance
    return brokerToday(state).value
  }
  const planInFebruary = trade('p1', '2026-02-10', 'plan', 10, 100)

  it.each([
    [
      'una apertura, con lo demás ya comprado',
      6500,
      { holdings: { plan: null, other: 500 }, other: 5000 },
      [
        planInFebruary,
        trade('o1', '2026-02-10', 'other', 5, 100),
        trade('e0', '2026-01-01', 'etf', 25, 200, 'opening'),
      ],
      5000,
      6500,
    ],
    [
      'una apertura de lo que no cotiza, sin nada antes',
      5000,
      { holdings: {}, other: null },
      [
        trade('p0', '2026-01-01', 'plan', 25, 200, 'opening'),
        trade('e1', '2026-03-05', 'etf', 1, 200),
      ],
      5000,
      5200,
    ],
    [
      'una compra de antes del cierre',
      5000,
      { holdings: {}, other: 5000 },
      [trade('p1', '2026-01-10', 'plan', 10, 100), trade('e1', '2026-03-05', 'etf', 1, 200)],
      4000,
      5200,
    ],
    [
      'un cambio de instrumento',
      2000,
      { holdings: { old: null, plan: null }, other: undefined },
      [trade('p1', '2026-01-10', 'plan', 10, 100), trade('o1', '2026-01-10', 'other', 10, 100)],
      0,
      2000,
    ],
  ])(
    'lo que se apunta después y ya estaba sale del cierre: %s',
    (_, saved, parts, transactions, openingBalance, value) => {
      expect(febClosed(saved, parts, transactions, openingBalance)).toBe(value)
    },
  )

  it('vender sin apuntar lo que no cotiza y recomprar más resta lo cobrado', () => {
    const moves = [
      trade('e1', '2026-03-01', 'etf', 1, 200),
      trade('p1', '2026-03-05', 'plan', 10, 200, 'sell'),
      trade('p2', '2026-03-10', 'plan', 15, 100),
    ]

    expect(febClosed(5000, { holdings: {}, other: 5000 }, moves, 5000)).toBe(4700)
  })

  it.each([
    ['ETF solo', 2000, { holdings: { etf: 2000 } }, [], 0, []],
    ['ETF y dinero', 7000, { holdings: { etf: 2000 }, other: 5000 }, [], 5000, []],
    ['ETF y PLAN', 3000, { holdings: { etf: 2000, plan: null } }, ['plan'], 0, []],
    ['los tres', 8000, { holdings: { etf: 2000, plan: null }, other: 5000 }, ['plan'], 5000, []],
    [
      'ETF y dinero de un cierre anterior',
      7000,
      { holdings: { etf: 2000 }, other: 5000, before: { etf: { units: 10, cost: 1000 } } },
      [],
      0,
      [close(1, 5000)],
    ],
  ])(
    'pasar los movimientos a otro instrumento no cambia la cuenta: %s',
    (_, value, parts, rest, balance, earlier) => {
      const held = (id: string) => {
        const state = mixed(
          { etf: 200, other: 200 },
          {
            transactions: [id, ...rest].map((each) => trade(each, '2026-01-10', each, 10, 100)),
            wealthSnapshots: [...earlier, { ...close(2, value), parts: { broker: parts } }],
          },
        )
        state.accounts.find((account) => account.id === 'broker')!.openingBalance = balance
        return state
      }
      expect([held('etf'), held('other')].map((state) => brokerToday(state).value)).toEqual([
        value,
        value,
      ])
      // Sin cotización, hereda lo que valía el anterior.
      const unpriced = { ...held('other'), quotes: {} }
      expect(brokerToday(unpriced).value).toBe(value)
    },
  )

  it('con más de un cambio de instrumento no elige quién hereda por el orden', () => {
    const forgotten = [
      trade('p1', '2026-01-10', 'plan', 10, 100),
      trade('o1', '2026-01-10', 'other', 10, 100),
    ]
    const oneGone = { holdings: { etf: 2000 }, other: 5000 }
    const merged = [forgotten[1], { ...forgotten[1], id: 'o2' }]
    const worthUnpriced = (value: number, parts: CloseParts, transactions: Transaction[]) =>
      brokerToday(
        mixed(
          {},
          { transactions, wealthSnapshots: [{ ...close(2, value), parts: { broker: parts } }] },
        ),
      )
        .positions.map((item) => [item.instrumentId, item.value])
        .toSorted()

    expect(worthUnpriced(7000, oneGone, forgotten)).toEqual(
      worthUnpriced(7000, oneGone, forgotten.toReversed()),
    )
    expect(worthUnpriced(3000, { holdings: { etf: 2000, old: null } }, merged)).toEqual(
      worthUnpriced(3000, { holdings: { old: null, etf: 2000 } }, merged),
    )
  })

  describe('títulos anteriores al cierre escritos después', () => {
    const bought = trade('e1', '2026-02-10', 'etf', 10, 100)
    const opened = (id: string, units = 25) => trade('a1', '2026-01-01', id, units, 200, 'opening')
    /** Cierra febrero con lo propuesto y después escribe `late`, que corrige lo que tenga su id. */
    const writtenLate = (
      transactions: Transaction[],
      balance: number,
      earlier: State['wealthSnapshots'],
      ...late: Transaction[]
    ) => {
      const at = (moves: Transaction[], wealthSnapshots: State['wealthSnapshots']) => {
        const state = mixed({ etf: 200 }, { transactions: moves, wealthSnapshots })
        state.accounts.find(({ id }) => id === 'broker')!.openingBalance = balance
        return state
      }
      const [{ value, parts }] = buildCloseProposals(at(transactions, earlier), 2, {
        unitPrices: { etf: { amount: 200, doubtful: false } },
      })
      const closes = [...earlier, { ...close(2, value!), parts: { broker: parts } }]
      const kept = transactions.filter(({ id }) => !late.some((move) => move.id === id))
      return brokerToday(at([...kept, ...late], closes))
    }
    const january = { ...close(1, 5000), parts: { broker: { holdings: {}, other: 5000 } } }

    it.each([
      ['con saldo inicial', [bought], 5000, [], opened('etf'), 7000],
      ['con un cierre anterior', [bought], 0, [close(1, 5000)], opened('etf'), 7000],
      ['con dos cierres con partes', [bought], 5000, [january], opened('etf'), 7000],
      ['junto a algo sin precio', [planInFebruary, bought], 5000, [], opened('etf'), 8000],
      ['de lo que no tiene precio', [planInFebruary, bought], 5000, [], opened('plan'), 8000],
      [
        'comprados otro año, con saldo 0',
        [bought],
        0,
        [close(1, 5000)],
        trade('a1', '2025-11-10', 'etf', 25, 200),
        7000,
      ],
      [
        'menos que los comprados en el mes del cierre',
        [bought],
        0,
        [close(1, 5000)],
        trade('a1', '2025-11-10', 'etf', 5, 200),
        3000,
      ],
      [
        'comprados en enero, con saldo 0',
        [bought],
        0,
        [close(1, 5000)],
        trade('a1', '2026-01-15', 'etf', 25, 200),
        7000,
      ],
    ])(
      'los de algo que el cierre ya nombra salen de su dinero sin instrumento: %s',
      (_, transactions, balance, earlier, late, value) => {
        expect(writtenLate(transactions, balance, earlier, late).value).toBe(value)
      },
    )

    const unpriced = (id: string, units: number) => ({ ...opened(id, units), unitPrice: 0 })

    it.each([
      ['25 ETF, con saldo inicial', [bought], 5000, [], unpriced('etf', 25), 7000],
      ['5 ETF, con saldo inicial', [bought], 5000, [], unpriced('etf', 5), 3000],
      ['25 ETF, con saldo 0', [bought], 0, [close(1, 5000)], unpriced('etf', 25), 7000],
      ['5 ETF, con saldo 0', [bought], 0, [close(1, 5000)], unpriced('etf', 5), 3000],
      [
        'PLAN, que no cotiza, con saldo 0',
        [planInFebruary, bought],
        0,
        [close(1, 5000)],
        unpriced('plan', 25),
        8000,
      ],
    ])(
      'los de una apertura sin precio también: %s',
      (_, transactions, balance, earlier, late, value) => {
        expect(writtenLate(transactions, balance, earlier, late).value).toBe(value)
      },
    )

    it('no se pierde si lo que trajo la apertura ya no estaba al cerrar', () => {
      const sold = trade('s1', '2026-02-20', 'plan', 25, 200, 'sell')

      expect(writtenLate([bought], 5000, [], opened('plan'), sold).value).toBe(7000)
    })

    const deposit: Transaction = {
      ...trade('d1', '2026-02-03', '', 0, 0),
      amount: 500,
      side: undefined,
      units: undefined,
      unitPrice: undefined,
      instrumentId: undefined,
    }

    it('no se lleva lo aportado sin instrumento', () => {
      const today = writtenLate([bought, deposit], 5000, [], opened('etf'))

      expect({ value: today.value, other: today.other.value }).toEqual({ value: 7500, other: 500 })
    })

    // Enero cerrado con 10 ETF, que costaron `cost`, y `other` sin instrumento.
    const januaryWith = (value: number, other: number, cost: number) => [
      {
        ...close(1, value),
        parts: {
          broker: { holdings: { etf: 2000 }, other, before: { etf: { units: 10, cost } } },
        },
      },
    ]

    it.each([
      ['con precio', opened('etf', 5)],
      ['sin precio', unpriced('etf', 5)],
    ])('una segunda apertura %s del mismo instrumento también sale de él', (_, second) => {
      const first = { ...opened('etf', 10), id: 'a0' }
      const today = writtenLate([first], 2000, januaryWith(3000, 1000, 2000), second)

      expect({ value: today.value, other: today.other.value }).toEqual({ value: 3000, other: 0 })
    })

    it.each([
      ['un split puesto al día', 20, 50, 9000],
      ['un split con el precio redondeado al alza', 30, 33.34, 11000],
      ['un precio corregido', 10, 120, 7000],
    ])('%s no son títulos nuevos', (_, units, unitPrice, value) => {
      const held = trade('e0', '2025-11-10', 'etf', 10, 100)
      const fixed = { ...held, units, unitPrice }
      const today = writtenLate([held], 0, januaryWith(7000, 5000, 1000), fixed)

      expect({ value: today.value, other: today.other.value }).toEqual({ value, other: 5000 })
    })
  })

  it('sin ningún precio, el dinero sin instrumento queda sin valor conocido', () => {
    const state = mixed({})
    state.accounts.find(({ id }) => id === 'broker')!.openingBalance = 1000

    expect(buildCloseProposals(state, 3, { unitPrices: {} })[0].parts).toEqual({
      holdings: { etf: null, plan: null },
      other: null,
      before: { etf: { units: 10, cost: 1000 }, plan: { units: 10, cost: 1000 } },
    })
  })
})

describe('una apertura en una cuenta con saldo inicial 0', () => {
  const opening = trade('a1', '2026-01-10', 'vwce', 10, 100, 'opening')
  const openings = (transactions: Transaction[], overrides: Partial<State> = {}, balance = 0) =>
    portfolio({ quotes: { vwce: quote('vwce', 110) }, transactions, ...overrides }, balance)
  const twrOf = (state: State) =>
    buildInvestmentDashboardViewModel(state, 3, 'twr', buildInvestmentToday(state, { date: TODAY }))
      .displayReturn

  it('lo que costó es dinero puesto, igual que con ese saldo inicial, en euros y en TWR', () => {
    const figures = (balance: number) => {
      const state = openings([opening], {}, balance)
      const { portfolioValue, investedCapital, gain, valueSeries } = cover(state, 3)
      return { portfolioValue, investedCapital, gain, valueSeries, twr: twrOf(state) }
    }

    expect(figures(0)).toMatchObject({ portfolioValue: 1100, investedCapital: 1000, gain: 100 })
    expect(figures(0).twr).toBeCloseTo(10, 6)
    expect(figures(0)).toEqual(figures(1000))
  })

  it('sin precio vale lo que costó y la posición se ve', () => {
    const vm = cover(openings([opening], { quotes: {} }), 3)

    expect(vm).toMatchObject({ portfolioValue: 1000, investedCapital: 1000, gain: 0 })
    expect(vm.positions).toMatchObject([{ value: 1000, invested: 1000, priced: false }])
  })

  it('varias aperturas, una en dólares y otra vendida en parte, cuadran con el total', () => {
    const inDollars = {
      ...trade('a2', '2026-01-10', 'fund', 10, 100, 'opening'),
      movementCurrency: 'EUR',
      exchange: { currency: 'USD', rate: 0.5, shownIn: 'base' as const },
    }
    const sale = trade('s1', '2026-02-10', 'vwce', 5, 120, 'sell')
    const vm = cover(openings([opening, inDollars, sale]), 3)

    // 5 × 110 € and the 500 € the fund cost, on 1.500 € less the 600 € taken out.
    expect(vm).toMatchObject({ portfolioValue: 1050, investedCapital: 900, gain: 150 })
    expect(
      Object.fromEntries(vm.positions.map((item) => [item.instrumentId, item.invested])),
    ).toEqual({ vwce: 400, fund: 500 })
    expect(vm.uninstrumented).toEqual([])
  })

  const fund = trade('f1', '2026-01-10', 'fund', 5, 100)
  const late = { ...opening, date: '2026-03-05', month: 3 as Month }

  it.each([
    ['con precio', { vwce: quote('vwce', 110) }, 1600, 100],
    ['sin precio', {}, 1500, 0],
  ])(
    'posterior a un cierre que no la tenía, entra como una compra y no mueve ese mes: %s',
    (_, quotes, value, gain) => {
      const closed = { ...close(1, 500), parts: { broker: { holdings: { fund: null } } } }
      const state = openings([fund, late], { quotes, wealthSnapshots: [closed] })
      const vm = cover(state, 3)

      expect(vm).toMatchObject({ portfolioValue: value, investedCapital: 1500, gain })
      expect(vm.valueSeries.map(({ values }) => values.slice(1, 3))).toEqual([
        [500, 500],
        [500, 500],
      ])
    },
  )

  it('la que ya estaba en el saldo de un cierre no se cuenta dos veces', () => {
    const vm = (wealthSnapshots: State['wealthSnapshots']) => {
      const state = openings([late], { wealthSnapshots })
      return { ...cover(state, 3), twr: twrOf(state) }
    }

    const byHand = vm([close(1, 1050)])
    expect(byHand).toMatchObject({ portfolioValue: 1100, investedCapital: 1000, gain: 100 })
    expect(byHand.valueSeries[0].values.slice(1, 3)).toEqual([1050, 1050])
    expect(byHand.twr).toBeCloseTo(10, 6)

    // Closed with all of it: 1.050 € and the 1.000 € of the fund, which has no price.
    const both = [opening, fund, { ...late, id: 'a2', instrumentId: 'fund', units: 5 }]
    const [{ value, parts }] = buildCloseProposals(openings(both), 1, {
      unitPrices: { vwce: { amount: 105, doubtful: false } },
    })
    const proposed = openings(both, {
      wealthSnapshots: [{ ...close(1, value!), parts: { broker: parts } }],
    })
    expect(cover(proposed, 3)).toMatchObject({ portfolioValue: 2100, investedCapital: 2000 })

    // Beside the fund, January kept 1.050 € with no instrument: the titles written down later.
    const untitled = { holdings: { fund: 500 }, other: 1050 }
    const state = openings([fund, late], {
      wealthSnapshots: [{ ...close(1, 1550), parts: { broker: untitled } }],
    })
    expect(cover(state, 3)).toMatchObject({ portfolioValue: 1600, investedCapital: 1500 })
  })

  // The close of January, by hand, and `late` titles written down in March; none has a price.
  const unpriced = (value: number, parts: CloseParts | undefined, moves: Transaction[]) => {
    const saved = { ...close(1, value), ...(parts && { parts: { broker: parts } }) }
    return cover(openings(moves, { quotes: {}, wealthSnapshots: [saved] }), 3)
  }
  const ten = Array.from({ length: 10 }, (_, index) => ({ ...late, id: `a${index}` }))

  it('varias que ya estaban en un cierre sin desglose se deciden juntas aunque hayan bajado', () => {
    expect(unpriced(9400, undefined, ten)).toMatchObject({
      portfolioValue: 9400,
      investedCapital: 10_000,
      gain: -600,
    })
  })

  it('si no caben todas en un cierre, cuentan como compras las que no caben', () => {
    const parts = { holdings: { fund: null }, other: 600 }
    const bought = { ...late, id: 'b1', units: 15 }

    // 600 € with no instrument are one of the ten; the other nine came later.
    expect(unpriced(1100, parts, [fund, ...ten]).portfolioValue).toBe(10_100)
    // The close had 1.000 € of titles; 1.500 € more were bought in February.
    expect(unpriced(1000, undefined, [late, bought])).toMatchObject({
      portfolioValue: 2500,
      investedCapital: 2500,
    })
  })

  it('lo que se vendió con ganancia antes del cierre no hace sitio a una apertura', () => {
    const parts = { holdings: { fund: null, vwce: 1000 } }
    const moves = [
      trade('b1', '2026-01-05', 'fund', 10, 100),
      trade('s1', '2026-01-10', 'fund', 9, 300, 'sell'),
      late,
    ]

    expect(unpriced(1000, parts, moves).portfolioValue).toBe(2000)
  })

  it.each([
    ['sin dinero sin instrumento', undefined],
    ['con él sin valor conocido', null],
  ])('la que explica un saldo corregido a mano no se suma a él: %s', (_, other) => {
    const parts = { holdings: { fund: null }, ...(other === null && { other }) }
    const opened = { ...late, units: 50 }

    expect(unpriced(5500, parts, [fund, opened])).toMatchObject({
      portfolioValue: 5500,
      investedCapital: 5500,
    })
  })

  it.each([
    ['lo que ganó lo demás no la explica', 2000, undefined, 3000],
    ['su dinero sin instrumento sí, aunque el saldo se bajara a mano', 2400, 1000, 2400],
  ])('ante un cierre que valora lo demás, %s', (_, value, other, worth) => {
    const parts = { holdings: { vwce: 2000 }, ...(other && { other }) }
    const bought = trade('b1', '2026-01-10', 'vwce', 5, 100)
    const opened = { ...late, instrumentId: 'fund' }

    expect(unpriced(value, parts, [bought, opened]).portfolioValue).toBe(worth)
  })

  it('de dos aperturas iguales, solo suma la que el cierre no tenía', () => {
    const parts = {
      holdings: { vwce: null },
      before: { vwce: { units: 10, cost: 1000 } },
    }

    expect(unpriced(1000, parts, ten.slice(0, 2)).portfolioValue).toBe(2000)
  })

  it('una en dólares sin cambio guardado no mueve lo puesto en las demás', () => {
    const old = { ...opening, id: 'a2', instrumentId: 'fund', movementCurrency: 'USD' }
    const { positions } = buildInvestmentToday(openings([opening, old], { quotes: {} }), {
      date: TODAY,
      fxRates: { 'USD/EUR': { rate: 0.5, date: TODAY, stale: false } },
    }).accounts.get('broker')!

    expect(positions.map(({ invested }) => invested)).toEqual([1000, 1000])
  })

  it('una venta anterior a su fecha no sale del dinero sin instrumento', () => {
    const deposit = { ...trade('d1', '2026-01-10', '', 0, 0), amount: 600, side: undefined }
    const sale = trade('s1', '2026-02-10', 'vwce', 5, 120, 'sell')
    const parts = { broker: { holdings: { fund: null }, other: 600 } }
    const state = openings([fund, deposit, sale, late], {
      wealthSnapshots: [{ ...close(1, 1100), parts }],
    })

    // 500 € of the fund, 600 € with no instrument and 5 × 110 €.
    expect(brokerToday(state)).toMatchObject({ value: 1650, other: { value: 600 } })
  })

  it('en una cuenta nueva no cambia los meses cerrados sin ella', () => {
    const bankOnly = { id: 'feb', year: 2026, month: 2 as Month, balances: { bank: 3000 } }
    const state = openings([late], { wealthSnapshots: [bankOnly] })

    expect(cover(state, 3).valueSeries[0].values).toEqual([0, 0, 0, 1100])
    expect(cover(state, 3).gain).toBe(100)
    expect(twrOf(state)).toBeCloseTo(10, 6)
  })
})

describe('línea temporal de la cuenta', () => {
  const nov2025 = trade('t1', '2025-11-10', 'vwce', 10, 100)
  const opening = trade('t1', '2026-02-10', 'vwce', 10, 50, 'opening')

  it.each([
    ['títulos de otro año', nov2025, []],
    ['una apertura', opening, []],
    ['títulos de otro año y febrero cerrado', nov2025, [close(2, 1180)]],
  ])('el saldo inicial es el valor de lo que ya se tenía: %s', (_, held, wealthSnapshots) => {
    const state = portfolio({ transactions: [held], wealthSnapshots }, 1150)

    expect(brokerToday(state)).toMatchObject({
      value: 1200,
      positions: [{ value: 1200, invested: 1150, gain: 50 }],
      other: { value: 0, invested: 0 },
    })
    expect(cover(state, 3).uninstrumented).toEqual([])
  })

  it.each([
    ['ya incluida en el saldo inicial', '2025-01-10', 1000],
    ['con saldo inicial 0', '2025-11-10', 0],
  ])('una compra de otro año %s cuenta una vez en lo puesto', (_, date, openingBalance) => {
    const state = portfolio({ transactions: [trade('t1', date, 'vwce', 10, 100)] }, openingBalance)
    const investmentToday = buildInvestmentToday(state, { date: TODAY })
    const dashboard = buildNeonDashboardViewModel({
      state,
      pending: [],
      range: '1a',
      today: TODAY,
      investmentToday,
    })

    const vm = cover(state, 3)
    expect(vm).toMatchObject({ portfolioValue: 1200, investedCapital: 1000, gain: 200 })
    expect(vm.valueSeries.map(({ values }) => values)).toEqual([
      [1000, 1000, 1000, 1200],
      [1000, 1000, 1000, 1000],
    ])
    expect(dashboard.investments).toMatchObject({
      value: formatMoney(1200, 'EUR'),
      invested: formatMoney(1000, 'EUR'),
    })
  })

  it('en enero manda el cierre de diciembre, también para lo que no cotiza', () => {
    const state = portfolio({
      transactions: [
        trade('t1', '2025-03-10', 'vwce', 10, 100),
        trade('t2', '2025-03-11', 'fund', 6, 100),
      ],
      wealthSnapshots: [close(12, 1900, 2025)],
    })
    const fund = (date: string) =>
      brokerToday(state, date).positions.find((position) => position.instrumentId === 'fund')?.value

    expect(fund('2025-12-31')).toBe(712.5)
    expect(fund('2026-01-01')).toBe(712.5)
    expect(cover(state, 3).valueSeries[0].values.slice(0, 3)).toEqual([1900, 1900, 1900])
  })

  it('los gráficos que cruzan años leen la misma línea que Inversión', () => {
    const state = portfolio({
      transactions: [
        trade('t1', '2024-11-10', 'vwce', 10, 100),
        trade('t2', '2025-06-10', 'fund', 5, 100),
      ],
    })
    const cashless = { ...state, accounts: state.accounts.filter(({ id }) => id === 'broker') }

    const timeline = wealthTimeline(cashless, [], 2026)
    const in2025 = timeline.filter(({ year }) => year === 2025).map(({ value }) => value)
    expect(in2025.slice(4, 6)).toEqual([1000, 1500])
    const dashboard = buildNeonDashboardViewModel({
      state: cashless,
      pending: [],
      range: 'from-2025-5',
      today: TODAY,
      investmentToday: buildInvestmentToday(cashless, { date: TODAY }),
    })
    expect(dashboard.investments.chart.readings.slice(0, 2).map(({ value }) => value)).toEqual([
      formatMoney(1000, 'EUR'),
      formatMoney(1500, 'EUR'),
    ])
  })

  it('el saldo que propone el cierre de un mes no cambia por estar ya cerrado', () => {
    const state = portfolio(
      {
        transactions: [trade('t1', '2026-03-05', 'vwce', 10, 100)],
        wealthSnapshots: [close(12, 1900, 2025), close(3, 5000)],
      },
      1000,
    )

    const { groups } = buildWealthViewModel(state, 3, 2026)
    expect(groups[1].rows[0]).toMatchObject({ calculated: 2900, snapshot: 5000 })
  })

  it('cambiar de año no pierde lo aportado después del saldo inicial', () => {
    const state = portfolio(
      {
        transactions: [trade('t1', '2026-02-10', 'fund', 10, 100)],
        wealthSnapshots: [close(1, 1000)],
      },
      1000,
    )

    expect(brokerToday(state, '2026-12-31').value).toBe(2000)
    expect(brokerToday(state, '2027-01-01').value).toBe(2000)
  })
})

describe('vender lo que cotiza', () => {
  const mixed = [
    trade('t1', '2026-01-10', 'vwce', 10, 100),
    trade('t2', '2026-01-12', 'fund', 6, 100),
  ]
  const sell = (units: number) => trade('sale', '2026-03-19', 'vwce', units, 120, 'sell')

  it('venderlo todo con pérdida deja la cuenta a cero, sin fila «sin instrumento»', () => {
    const sale = trade('sale', '2026-03-19', 'vwce', 10, 80, 'sell')
    const state = portfolio({ transactions: [mixed[0], sale] })

    expect(brokerToday(state).value).toBe(0)
    expect(cover(state, 3).uninstrumented).toEqual([])
  })

  it('un mes pasado tampoco lista la ganancia de lo vendido como «sin instrumento»', () => {
    const state = portfolio({ transactions: [...mixed, sell(10)] })

    expect(cover(state, 3, '2026-04-02').uninstrumented).toEqual([])
  })

  it('sigue a cero mientras llegan las cotizaciones', () => {
    const state = portfolio({ quotes: {}, transactions: [mixed[0], sell(10)] })

    expect(brokerToday(state).value).toBe(0)
  })

  it.each([9, 10])('vender %i de 10 títulos no cambia lo que vale el fondo', (units) => {
    const state = portfolio({
      transactions: [...mixed, sell(units)],
      wealthSnapshots: [close(2, 1600)],
    })

    const { positions, value } = brokerToday(state)
    expect(positions.find((position) => position.instrumentId === 'fund')?.value).toBe(600)
    expect(value).toBe(600 + (10 - units) * 120)
  })

  it.each([
    ['mixta', mixed, 0, []],
    ['mixta con cierre', mixed, 0, [close(2, 1600)]],
    ['de otro año', [trade('t1', '2025-11-10', 'vwce', 10, 100), mixed[1]], 0, []],
    [
      'de otro año cerrada en diciembre',
      [trade('t1', '2025-11-10', 'vwce', 10, 100)],
      900,
      [close(12, 1100, 2025)],
    ],
    ['con apertura', [trade('t1', '2026-01-10', 'vwce', 10, 50, 'opening'), mixed[1]], 1150, []],
    ['con saldo inicial', mixed, 400, []],
  ])(
    'cuenta %s: vender a precio de hoy no cambia el neto y las secciones coinciden',
    (_, transactions, openingBalance, wealthSnapshots) => {
      const read = (sale: Transaction[]) => {
        const state = portfolio(
          { transactions: [...transactions, ...sale], wealthSnapshots },
          openingBalance,
        )
        const investmentToday = buildInvestmentToday(state, { date: TODAY })
        const wealth = buildWealthViewModel(state, 3, 2026, investmentToday)
        const vm = cover(state, 3)
        const { investments } = buildNeonDashboardViewModel({
          state,
          pending: [],
          range: '1a',
          today: TODAY,
          investmentToday,
        })
        const totals = monthTotals(wealth, 3)

        expect(totals.investment).toBe(vm.portfolioValue)
        expect(investments.value).toBe(formatMoney(vm.portfolioValue, 'EUR'))
        if (vm.investedCapital > 0) {
          expect(investments.invested).toBe(formatMoney(vm.investedCapital, 'EUR'))
        }
        expect(holdings(wealth, 3)[1]).toMatchObject({
          total: formatMoney(totals.investment, 'EUR'),
          rows: [{ value: formatMoney(totals.investment, 'EUR') }],
        })
        return totals.net
      }

      const before = read([])
      expect([read([sell(4)]), read([sell(10)])]).toEqual([before, before])
    },
  )
})

describe('el día de hoy', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('cambia de mes a medianoche en la zona del usuario, no en UTC', () => {
    vi.stubEnv('TZ', 'Europe/Madrid')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-31T22:30:00Z') })
    setActivePinia(createTestPinia())
    useFinancialStateStore().replaceState(portfolio())

    expect(useMarketStore().investmentToday).toMatchObject({ year: 2026, month: 4 })
  })
})
