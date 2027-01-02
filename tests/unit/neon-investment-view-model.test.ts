import { describe, expect, it } from 'vitest'

import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { accountLedgers, monthEnd } from '../../src/domain/investment/account-ledger'
import { pricesOver } from '../../src/domain/investment/benchmarks'
import { twrSeries } from '../../src/domain/investment/contributions'
import type { Month } from '../../src/lib/month'
import {
  CHART_HEIGHT,
  COMPACT_HEIGHT,
  compactChart,
  dropRows,
  feeRows,
  gainSpark,
  leadFigure,
  maxDrawdown,
  portfolioChart,
  accountRows,
} from '../../src/neon/sections/investment/view-model'
import { coverRange } from '../../src/neon/sections/investment/cover-range'
import { makeState } from '../helpers/state'
import type { State, Transaction } from '../../src/scripts/types'

function buy(
  id: string,
  category: string,
  date: string,
  units: number,
  unitPrice: number,
  symbol?: string,
  fee = 0,
): Transaction {
  return {
    id,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'investment',
    accountId: 'broker',
    destinationAccountId: category.toLowerCase(),
    categoryId: category,
    description: `Compra ${units} ${symbol ?? ''}`.trim(),
    amount: units * unitPrice,
    side: 'buy',
    units,
    unitPrice,
    symbol,
    ...(symbol ? { instrumentId: 'i-vwce' } : {}),
    fee,
  }
}

/**
 * Fondos: 1.000 € in January and 1.200 € in February; Oro: 200 € in February.
 * The March close values them at 2.640 € and 180 €: 2.820 € against 2.400 €.
 */
function portfolio(overrides: Record<string, unknown> = {}): State {
  return makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'broker', name: 'Broker', openingBalance: 0 },
      { kind: 'investment', id: 'fondos', name: 'Fondos', openingBalance: 0 },
      { kind: 'investment', id: 'oro', name: 'Oro', openingBalance: 0 },
    ],
    categories: [
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
      { id: 'Oro', kind: 'investment', name: 'Oro', sortOrder: 1 },
    ],
    transactions: [
      buy('t1', 'Fondos', '2026-01-10', 10, 100, 'VWCE', 1.5),
      buy('t2', 'Fondos', '2026-02-15', 10, 120, 'VWCE'),
      buy('t3', 'Oro', '2026-02-20', 4, 50, undefined, 2),
    ],
    wealthSnapshots: [
      { id: 'snap-2026-03', year: 2026, month: 3, balances: { fondos: 2640, oro: 180 } },
    ],
    contributions: [],
    instruments: [
      {
        id: 'i-vwce',
        type: 'etf',
        symbol: 'VWCE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
    ],
    quotes: {},
    ...overrides,
  })
}

const simple = (state = portfolio(), month = 3 as Month) =>
  buildInvestmentDashboardViewModel(state, month, 'simple')

/** 2.400 € went in and, in March, a sale took out 5.000 €: 2.600 € more than was put in. */
const withdrawn = () => {
  const sale = { ...buy('t4', 'Fondos', '2026-03-10', 10, 500, 'VWCE'), side: 'sell' as const }
  const { transactions } = portfolio()
  return simple(portfolio({ transactions: [...transactions, { ...sale, amount: -5000 }] }))
}

/** The heights a path goes through. */
const ys = (d: string) => [...d.matchAll(/ (-?[\d.]+)(?= L|$)/g)].map(([, y]) => Number(y))

describe('coverRange', () => {
  const rangeOf = (state: State, month: Month, picked: '1a' | 'from-2020-1') =>
    coverRange(accountLedgers(state), { year: state.year, month }, picked)

  it('en enero, el último año empieza en el enero anterior', () => {
    const range = rangeOf(portfolio({ year: 2027 }), 1, '1a')
    expect(range.from).toBe(monthEnd(2026, 1))
    expect(range.options.at(-1)?.span).toBe('ene 2026 – ene 2027')
  })

  it('no retrocede más allá del mes anterior al primer registro, tampoco a mano', () => {
    const state = portfolio()
    expect(rangeOf(state, 3, '1a').from).toBe(monthEnd(2025, 12))
    expect(rangeOf(state, 3, 'from-2020-1')).toMatchObject({
      from: monthEnd(2025, 12),
      selected: '1a',
    })
  })
})

describe('pricesOver', () => {
  const first = {
    closes: Array.from({ length: 13 }, (_, month) => 100 + month),
    daily: Array.from({ length: 366 }, () => 112),
  }
  const over = (closes: number[], holdLast: boolean) =>
    pricesOver([first, { closes, daily: closes }], {
      firstYear: 2025,
      skip: 11,
      count: 3,
      holdLast,
    })

  it('encadena dos años aunque lleguen en escalas distintas y conserva el último cierre de un mes sin sesión', () => {
    expect(over([224], true).closes).toEqual([111, 112, 112])
    const { closes, daily, firstDay } = over([224, 448], false)
    expect(closes).toEqual([111, 112, 224])
    // 1 January 2026 follows 31 December 2025, on the same scale.
    expect([firstDay, daily.length, daily[365], daily[366]]).toEqual(['2024-12-31', 367, 112, 224])
  })
})

describe('portfolioChart', () => {
  it('en simple dibuja lo que vale frente a lo que has puesto, con lo aportado al final de su línea', () => {
    const chart = portfolioChart(simple(), 'simple', [], null)
    expect(chart.lines.map((line) => [line.key, line.dashed])).toEqual([
      ['invested', true],
      ['value', false],
    ])
    expect(chart.ends.map(({ name, figure }) => [name, figure])).toEqual([
      ['Tu cartera', ''],
      ['Aportado', '2.400,00\u00a0€'],
    ])
    expect(chart.months.map((month) => month.text)).toEqual(['dic 25', 'ene 26', 'feb', 'mar'])
    expect(chart.label).toBe(
      'Lo que vale tu cartera frente a lo que has puesto, 2.400,00\u00a0€. Hoy vale 2.820,00\u00a0€.',
    )
    expect(chart.zero).toBeNull()
  })

  it('con más retirado que aportado, las dos líneas y el cero caben en el marco', () => {
    const chart = portfolioChart(withdrawn(), 'simple', [], null)
    const heights = chart.lines.flatMap(({ d }) => ys(d))
    const tops = chart.grid.map(({ top }) => (top / 100) * CHART_HEIGHT)

    expect(chart.ends.at(-1)).toMatchObject({ name: 'Aportado', figure: '−2.600,00\u00a0€' })
    expect(chart.grid.some(({ value }) => value === 0)).toBe(true)
    expect(Math.max(...heights)).toBeLessThanOrEqual(Math.max(...tops) + 0.1)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(Math.min(...tops) - 0.1)
  })

  it('en TWR dibuja solo la rentabilidad acumulada, con la línea del cero', () => {
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')
    const chart = portfolioChart(vm, 'twr', [0, 4, 9, 20], null)
    expect(chart.label).toContain('+20,0\u00a0%')
    expect(chart.lines.map((line) => line.key)).toEqual(['value'])
    expect(chart.ends).toHaveLength(1)
    expect(chart.ends[0].name).toBe('Tu cartera')
    expect(chart.zero).not.toBeNull()
    expect(chart.grid.some((line) => line.text === '0\u00a0%')).toBe(true)
  })
})

describe('compactChart', () => {
  it('en simple dibuja las dos líneas sobre el área, sin rejilla ni cifras, con los meses y un punto por cierre', () => {
    const chart = compactChart(simple(), 'simple', [])
    expect(chart.lines.map((line) => [line.key, line.dashed])).toEqual([
      ['invested', true],
      ['value', false],
    ])
    expect(chart.months.map((month) => month.text)).toEqual(['dic 25', 'ene 26', 'feb', 'mar'])
    expect(chart.points).toHaveLength(4)
    expect(chart.label).toBe(portfolioChart(simple(), 'simple', [], null).label)
  })

  it('con más retirado que aportado, las dos líneas caben en el marco', () => {
    const chart = compactChart(withdrawn(), 'simple', [])
    expect(Math.max(...chart.lines.flatMap(({ d }) => ys(d)))).toBeLessThanOrEqual(COMPACT_HEIGHT)
  })
})

describe('leadFigure', () => {
  const twr = [0, 4, 9, 20]

  it('en reposo es el valor de la cartera en euros enteros, con su ganancia y su rentabilidad', () => {
    expect(leadFigure(simple(), 'simple', twr, null)).toEqual({
      value: '2.820\u00a0€',
      gain: '+420\u00a0€',
      ret: '+17,5\u00a0%',
      tone: 'gain',
      retTone: 'gain',
      falling: false,
      when: null,
    })
  })

  it('al mirar un cierre es su valor y lo ganado sobre lo que se había puesto a esa fecha', () => {
    expect(leadFigure(simple(), 'simple', twr, 1)).toMatchObject({
      value: '1.000\u00a0€',
      gain: '0\u00a0€',
      ret: '0,0\u00a0%',
      tone: 'neutral',
      when: 'ene 2026',
    })
    expect(leadFigure(simple(), 'simple', twr, 3)).toMatchObject({
      value: '2.820\u00a0€',
      gain: '+420\u00a0€',
      ret: '+17,5\u00a0%',
      when: 'mar 2026',
    })
  })
})

describe('maxDrawdown y dropRows', () => {
  // Cumulative TWR in %, one point per month close after the opening one.
  it('encuentra la peor caída de máximo a fondo y cuándo se recupera', () => {
    const drawdown = maxDrawdown([0, 10, 4, -1, 12, 13])
    expect(drawdown).toMatchObject({ peak: 1, trough: 3, recovery: 4 })
    expect(drawdown?.depth).toBeCloseTo(-0.1, 6)
  })

  it('lo que supuso la caída sale en la moneda base', () => {
    const drawdown = maxDrawdown([0, 10, 4, -1, 12])
    expect(dropRows(drawdown, [1000, 1100, 1040, 990, 1120], 'USD')[1]).toEqual({
      label: 'En dinero',
      value: '−110,00\u00a0US$',
      tone: 'loss',
    })
  })
})

describe('accountRows', () => {
  it('cada cuenta trae qué posiciones tiene, peso, valor, resultado y su evolución en el periodo', () => {
    const [fondos, oro] = accountRows(simple())
    expect(fondos).toMatchObject({
      id: 'fondos',
      name: 'Fondos',
      holdings: '1 posición',
      contents: 'VWCE',
      weight: '93,6\u00a0%',
      value: '2.640,00\u00a0€',
      gain: '+440,00\u00a0€',
      ret: '+20,0\u00a0%',
      tone: 'gain',
      openLabel: 'Ver Fondos',
      sparkLabel: 'Fondos: +20,0\u00a0% en el periodo',
    })
    expect(oro).toMatchObject({
      holdings: null,
      contents: null,
      gain: '−20,00\u00a0€',
      tone: 'loss',
    })
  })

  it('la evolución del periodo descuenta lo aportado y parte de lo que valía al empezar', () => {
    const state = portfolio({
      accounts: [
        { id: 'broker', kind: 'cash', name: 'Broker', openingBalance: 0 },
        { id: 'fondos', kind: 'investment', name: 'Fondos', openingBalance: 1000 },
      ],
      transactions: [buy('t1', 'Fondos', '2026-02-10', 5, 100, 'VWCE')],
      wealthSnapshots: [{ id: 'snap-2026-03', year: 2026, month: 3, balances: { fondos: 1650 } }],
    })
    const [fondos] = accountRows(simple(state), 'period')
    // 1.000 € at the start plus 500 € put in: 1.500 € that became 1.650 €.
    expect(fondos).toMatchObject({
      gain: '+150,00\u00a0€',
      ret: '+10,0\u00a0%',
      sparkLabel: 'Fondos: +10,0\u00a0% en el periodo',
    })
    // The figure over the chart says the same of the whole portfolio.
    expect(leadFigure(simple(state), 'simple', [], null, 'period')).toMatchObject({
      gain: '+150\u00a0€',
      ret: '+10,0\u00a0%',
    })
  })

  it('el gráfico de la ganancia parte de cero: por encima si se gana y por debajo si se pierde', () => {
    const won = gainSpark([300, 250, 500])
    const lost = gainSpark([300, 250, 100])
    // It starts on its zero, whatever had been won before.
    expect(won?.line.startsWith(`M0 ${won.zero} `)).toBe(true)
    expect(lost?.line.startsWith(`M0 ${lost.zero} `)).toBe(true)
    // In the box y grows downwards.
    expect(won?.end.y).toBeLessThan(won?.zero ?? 0)
    expect(lost?.end.y).toBeGreaterThan(lost?.zero ?? Infinity)
    expect(gainSpark([300])).toBeNull()
  })

  it('sin dinero puesto en el periodo no da un porcentaje, aunque se haya retirado más de lo aportado', () => {
    const fondos = accountRows(withdrawn()).find((row) => row.id === 'fondos')
    expect(fondos?.sparkLabel).toBe('Fondos: sin porcentaje en el periodo')
  })
})

describe('feeRows', () => {
  const year = (opens: number) => ({ from: monthEnd(opens, 0), label: 'último año' })

  it('suma las comisiones del periodo y las compara con lo aportado', () => {
    expect(feeRows(portfolio(), 3, 2400, year(2026))).toEqual([
      { label: 'Pagadas · último año', value: '3,50\u00a0€', tone: 'neutral' },
      { label: 'Sobre lo aportado', value: '0,15\u00a0%', tone: 'neutral' },
    ])
  })

  it('una compra de fin de año que cuenta en enero paga su comisión en el año siguiente', () => {
    const transactions = [
      { ...buy('a', 'Fondos', '2026-12-30', 1, 100, 'VWCE', 5), month: 1 as Month },
    ]
    expect(feeRows(portfolio({ year: 2026, transactions }), 3, 100, year(2026))).toEqual([])
    expect(feeRows(portfolio({ year: 2027, transactions }), 3, 100, year(2027))[0]).toMatchObject({
      value: '5,00\u00a0€',
    })
  })
})

describe('twrSeries', () => {
  // Fondos is worth 1.000 € at the January close and 1.200 € at the March
  // one, with nothing put in: +20 % by March. February has no close.
  const closes = () =>
    portfolio({
      transactions: [buy('t1', 'Fondos', '2026-01-10', 10, 100, 'VWCE')],
      wealthSnapshots: [
        { id: 'snap-2026-01', year: 2026, month: 1, balances: { fondos: 1000, oro: 0 } },
        { id: 'snap-2026-03', year: 2026, month: 3, balances: { fondos: 1200, oro: 0 } },
      ],
    })

  it('da la TWR acumulada en cada cierre y arrastra la última a los meses sin cierre', () => {
    const series = twrSeries(closes(), 3)
    expect(series).toHaveLength(4)
    expect(series[0]).toBe(0)
    expect(series[1]).toBeCloseTo(0, 6)
    expect(series[2]).toBeCloseTo(0, 6)
    expect(series[3]).toBeCloseTo(20, 6)
  })
})
