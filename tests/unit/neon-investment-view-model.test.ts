import { describe, expect, it } from 'vitest'

import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { twrSeries } from '../../src/domain/investment/contributions'
import { diagnosePositions } from '../../src/neon/sections/investment/position-diagnostic'
import type { Month } from '../../src/lib/month'
import {
  CHART_HEIGHT,
  COMPACT_HEIGHT,
  compactChart,
  coverCards,
  dropRows,
  feeRows,
  leadFigure,
  periodOptions,
  quoteNotice,
  maxDrawdown,
  periodFigures,
  portfolioChart,
  scoreCaption,
  accountRows,
  sortLabel,
  sortByKey,
} from '../../src/neon/sections/investment/view-model'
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

it('distinguishes broker movements grouped into one row from an asset outside the selected period', () => {
  const state = portfolio({
    accounts: [
      { id: 'broker', kind: 'cash', name: 'Broker A', openingBalance: 0 },
      { id: 'second', kind: 'cash', name: 'Broker B', openingBalance: 0 },
      { id: 'fondos', kind: 'investment', name: 'Fondos', openingBalance: 0 },
      { id: 'oro', kind: 'investment', name: 'Oro', openingBalance: 0 },
    ],
    transactions: [
      buy('t1', 'Fondos', '2026-01-10', 10, 100),
      { ...buy('t2', 'Fondos', '2026-01-15', 10, 120), accountId: 'second' },
      buy('t3', 'Oro', '2026-02-20', 4, 50),
    ],
  })
  const visible = simple(state, 1).accounts.map((account) => account.id)

  expect(diagnosePositions(state, 1, visible, 'fondos')).toEqual([
    'position-visible',
    'position-category',
    'position-grouped',
  ])
  expect(diagnosePositions(state, 1, visible, 'oro')).toEqual([
    'position-empty',
    'position-outside-period',
  ])
})

describe('periodFigures', () => {
  it('en simple da la rentabilidad con la ganancia, lo que vale y lo que has puesto', () => {
    expect(periodFigures(simple(), 'simple', { latest: true, twr: 0 })).toEqual([
      { key: 'return', label: 'Rentabilidad', value: '+17,5 %', sub: '+420,00 €', tone: 'gain' },
      { key: 'value', label: 'Vale hoy', value: '2.820,00 €', sub: '', tone: 'neutral' },
      { key: 'invested', label: 'Has puesto', value: '2.400,00 €', sub: '', tone: 'neutral' },
    ])
  })

  it('en TWR la cifra es la TWR, sin importe debajo', () => {
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')
    const [first] = periodFigures(vm, 'twr', { latest: true, twr: 20 })
    expect(first).toMatchObject({ label: 'Rentabilidad TWR', value: '+20,0\u00a0%', tone: 'gain' })
    expect(first.sub).toBe('')
  })

  it('un mes pasado dice cuándo valía, no «hoy»', () => {
    const [, value] = periodFigures(simple(), 'simple', { latest: false, twr: 0 })
    expect(value.label).toBe('Valía a 31 mar 2026')
  })

  it('sin aportación positiva, el guion no se colorea aunque haya ganancia', () => {
    const [first] = periodFigures(withdrawn(), 'simple', { latest: true, twr: 0 })
    expect(first).toMatchObject({ value: '—', tone: 'neutral' })
  })

  it('una pérdida lleva el tono de pérdida y el menos tipográfico', () => {
    const state = portfolio({
      wealthSnapshots: [
        { id: 'snap-2026-03', year: 2026, month: 3, balances: { fondos: 2000, oro: 100 } },
      ],
    })
    const [first] = periodFigures(simple(state), 'simple', { latest: true, twr: 0 })
    expect(first).toMatchObject({ value: '−12,5 %', sub: '−300,00 €', tone: 'loss' })
  })
})

describe('scoreCaption', () => {
  it('dice sobre cuánto se ha ganado', () => {
    expect(scoreCaption(420, 2400, 'EUR')).toBe('+420,00\u00a0€ sobre 2.400,00\u00a0€')
  })

  it('sin aportación positiva dice solo si es ganancia o pérdida', () => {
    expect(scoreCaption(5420, -2600, 'EUR')).toBe('+5.420,00\u00a0€ de ganancia')
    expect(scoreCaption(-100, 0, 'EUR')).toBe('−100,00\u00a0€ de pérdida')
  })
})

describe('portfolioChart', () => {
  it('en simple dibuja lo que vale frente a lo que has puesto, con su cifra al final de cada línea', () => {
    const chart = portfolioChart(simple(), 'simple', [], null)
    expect(chart.lines.map((line) => [line.key, line.dashed])).toEqual([
      ['invested', true],
      ['value', false],
    ])
    expect(chart.ends.map(({ name, figure }) => [name, figure])).toEqual([
      ['Tu cartera', '2.820,00\u00a0€'],
      ['Has puesto', '2.400,00\u00a0€'],
    ])
    expect(chart.months.map((month) => month.text)).toEqual(['ene', 'feb', 'mar'])
    expect(chart.label).toBe(
      'Lo que vale tu cartera frente a lo que has puesto. A 31 mar 2026 vale 2.820,00\u00a0€.',
    )
    expect(chart.zero).toBeNull()
  })

  it('las líneas de la rejilla van en importes redondos, de abajo arriba y sin bajar de cero', () => {
    const { grid } = portfolioChart(simple(), 'simple', [], null)
    const values = grid.map((line) => line.value)
    expect(values[0]).toBeGreaterThanOrEqual(0)
    expect(values).toEqual([...values].sort((a, b) => a - b))
    expect(grid.at(-1)?.text).toMatch(/^[\d.]+\u00a0€$/)
  })

  it('con más retirado que aportado, las dos líneas y el cero caben en el marco', () => {
    const chart = portfolioChart(withdrawn(), 'simple', [], null)
    const heights = chart.lines.flatMap(({ d }) => ys(d))
    const tops = chart.grid.map(({ top }) => (top / 100) * CHART_HEIGHT)

    expect(chart.ends.at(-1)).toMatchObject({ name: 'Has puesto', figure: '−2.600,00\u00a0€' })
    expect(chart.grid.some(({ value }) => value === 0)).toBe(true)
    expect(Math.max(...heights)).toBeLessThanOrEqual(Math.max(...tops) + 0.1)
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(Math.min(...tops) - 0.1)
  })

  it('en TWR dibuja solo la rentabilidad acumulada, con la línea del cero', () => {
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')
    const chart = portfolioChart(vm, 'twr', [0, 4, 9, 20], null)
    expect(chart.ends[0].figure).toBe('+20,0\u00a0%')
    expect(chart.lines.map((line) => line.key)).toEqual(['value'])
    expect(chart.ends).toHaveLength(1)
    expect(chart.ends[0].name).toBe('Tu cartera')
    expect(chart.zero).not.toBeNull()
    expect(chart.grid.some((line) => line.text === '0\u00a0%')).toBe(true)
  })

  it.each([
    [
      [0, -0.4, 0.3],
      ['−0,4', '−0,2', '0,0', '+0,2', '+0,4'],
    ],
    [
      [0, 0.9],
      ['0,00', '+0,25', '+0,50', '+0,75', '+1,00'],
    ],
    [
      [0, 0.09],
      ['0,000', '+0,025', '+0,050', '+0,075', '+0,100'],
    ],
    [
      [0, 1e-14],
      ['0,00', '+0,01'],
    ],
  ])('en TWR de %j cada marca del eje dice su valor, sin repetirse', (twr, marks) => {
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')

    expect(portfolioChart(vm, 'twr', twr, null).grid.map(({ text }) => text)).toEqual(
      marks.map((mark) => `${mark}\u00a0%`),
    )
  })

  it('en euros, un rango de céntimos escribe los decimales de sus marcas', () => {
    const vm = simple()
    const small = {
      ...vm,
      valueSeries: vm.valueSeries.map((line) => ({ ...line, values: [0, 0.8] })),
    }

    expect(portfolioChart(small, 'simple', [], null).grid.map(({ text }) => text)).toEqual(
      ['0,0', '0,2', '0,4', '0,6', '0,8'].map((mark) => `${mark}\u00a0€`),
    )
  })
})

describe('compactChart', () => {
  it('en simple dibuja las dos líneas sobre el área, sin rejilla ni cifras, con los meses y un punto por cierre', () => {
    const chart = compactChart(simple(), 'simple', [])
    expect(chart.lines.map((line) => [line.key, line.dashed])).toEqual([
      ['invested', true],
      ['value', false],
    ])
    expect(chart.months.map((month) => month.text)).toEqual(['ene', 'feb', 'mar'])
    expect(chart.points).toHaveLength(4)
    expect(chart.label).toBe(portfolioChart(simple(), 'simple', [], null).label)
  })

  it('con más retirado que aportado, las dos líneas caben en el marco', () => {
    const chart = compactChart(withdrawn(), 'simple', [])
    expect(Math.max(...chart.lines.flatMap(({ d }) => ys(d)))).toBeLessThanOrEqual(COMPACT_HEIGHT)
  })

  it('en TWR dibuja una sola línea', () => {
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')
    expect(compactChart(vm, 'twr', [0, 4, 9, 20]).lines.map((line) => line.key)).toEqual(['value'])
  })

  it('con más de seis meses escribe uno sí y otro no, acabando siempre en el último', () => {
    const state = portfolio({
      wealthSnapshots: [
        { id: 'snap-2026-09', year: 2026, month: 9, balances: { fondos: 2640, oro: 180 } },
      ],
    })
    const vm = buildInvestmentDashboardViewModel(state, 9, 'simple')
    const { months } = compactChart(vm, 'simple', [])
    expect(months.map((month) => month.text)).toEqual(['ene', 'mar', 'may', 'jul', 'sep'])
  })
})

describe('leadFigure', () => {
  const twr = [0, 4, 9, 20]

  it('en reposo es el valor de la cartera en euros enteros, con su ganancia y su rentabilidad', () => {
    expect(leadFigure(simple(), 'simple', twr, 2026, null)).toEqual({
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
    expect(leadFigure(simple(), 'simple', twr, 2026, 1)).toMatchObject({
      value: '1.000\u00a0€',
      gain: '0\u00a0€',
      ret: '0,0\u00a0%',
      tone: 'neutral',
      when: 'ene 2026',
    })
    expect(leadFigure(simple(), 'simple', twr, 2026, 3)).toMatchObject({
      value: '2.820\u00a0€',
      gain: '+420\u00a0€',
      ret: '+17,5\u00a0%',
      when: 'mar 2026',
    })
  })

  it('el primer punto es el inicio del año', () => {
    expect(leadFigure(simple(), 'simple', twr, 2026, 0).when).toBe('Inicio de 2026')
  })

  it('en TWR la rentabilidad es la TWR y no hay ganancia en euros', () => {
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')
    expect(leadFigure(vm, 'twr', twr, 2026, null)).toMatchObject({ gain: '', ret: '+20,0\u00a0%' })
    expect(leadFigure(vm, 'twr', twr, 2026, 1)).toMatchObject({ gain: '', ret: '+4,0\u00a0%' })
  })

  it('una pérdida lleva el tono de pérdida, el menos tipográfico y la flecha hacia abajo', () => {
    const state = portfolio({
      wealthSnapshots: [
        { id: 'snap-2026-03', year: 2026, month: 3, balances: { fondos: 2000, oro: 100 } },
      ],
    })
    expect(leadFigure(simple(state), 'simple', twr, 2026, null)).toMatchObject({
      gain: '−300\u00a0€',
      ret: '−12,5\u00a0%',
      tone: 'loss',
      falling: true,
    })
  })

  it('sin aportación positiva, el tono de ganancia es solo de la cifra en euros', () => {
    expect(leadFigure(withdrawn(), 'simple', twr, 2026, null)).toMatchObject({
      ret: '—',
      tone: 'gain',
      retTone: 'neutral',
    })
  })

  it('un punto fuera de la serie se queda en su extremo', () => {
    expect(leadFigure(simple(), 'simple', twr, 2026, 99).when).toBe('mar 2026')
    expect(leadFigure(simple(), 'simple', twr, 2026, -3).when).toBe('Inicio de 2026')
  })
})

describe('maxDrawdown y dropRows', () => {
  // Cumulative TWR in %, one point per month close after the opening one.
  it('encuentra la peor caída de máximo a fondo y cuándo se recupera', () => {
    const drawdown = maxDrawdown([0, 10, 4, -1, 12, 13])
    expect(drawdown).toMatchObject({ peak: 1, trough: 3, recovery: 4 })
    expect(drawdown?.depth).toBeCloseTo(-0.1, 6)
  })

  it('una caída sin recuperar acaba en el último punto', () => {
    expect(maxDrawdown([0, 20, 5, 2])).toMatchObject({ peak: 1, trough: 3, recovery: null })
  })

  it('las caídas de hasta el 5 % no cuentan', () => {
    expect(maxDrawdown([0, 10, 5, 12])).toBeNull()
  })

  it('escribe la caída, lo que supuso en la moneda base sobre el máximo y lo que tardó en recuperarse', () => {
    const drawdown = maxDrawdown([0, 10, 4, -1, 12])
    expect(dropRows(drawdown, [1000, 1100, 1040, 990, 1120], 'EUR')).toEqual([
      { label: 'Peor caída', value: '−10,0\u00a0%', tone: 'loss' },
      { label: 'En euros', value: '−110,00\u00a0€', tone: 'loss' },
      { label: 'Recuperación', value: '3 meses', tone: 'neutral' },
    ])
    expect(dropRows(drawdown, [1000, 1100, 1040, 990, 1120], 'USD')[1]).toEqual({
      label: 'En dólares estadounidenses',
      value: '−110,00\u00a0US$',
      tone: 'loss',
    })
  })

  it('una caída sin recuperar lo dice', () => {
    const rows = dropRows(maxDrawdown([0, 20, 5]), [1000, 1200, 1050], 'EUR')
    expect(rows[2]).toEqual({ label: 'Recuperación', value: 'Sin recuperar', tone: 'neutral' })
  })

  it('sin caídas ni comisiones no hay tarjeta: lo dice una línea', () => {
    const free = portfolio()
    free.transactions = free.transactions.map((tx) => ({ ...tx, fee: 0 }))
    const drops = dropRows(maxDrawdown([0, 10, 4, 12]), [1000, 1100, 1040, 1120], 'EUR')

    expect(coverCards(dropRows(null, [], 'EUR'), feeRows(free, 3, 2400), 2026)).toEqual({
      cards: [],
      quiet: 'Sin caídas de más del 5 % · Sin comisiones en 2026',
    })
    expect(coverCards(drops, feeRows(free, 3, 2400), 2026)).toEqual({
      cards: [{ id: 'investment-drops', title: 'Caídas máximas', rows: drops }],
      quiet: 'Sin comisiones en 2026',
    })
  })
})

describe('accountRows y sortByKey', () => {
  it('cada cuenta trae cuántas posiciones tiene, peso, valor, resultado y su evolución en el periodo', () => {
    const [fondos, oro] = accountRows(simple())
    expect(fondos).toMatchObject({
      id: 'fondos',
      name: 'Fondos',
      holdings: '1 posición',
      weight: '93,6\u00a0%',
      value: '2.640,00\u00a0€',
      gain: '+440,00\u00a0€',
      ret: '+20,0\u00a0%',
      tone: 'gain',
      change: '+20,0\u00a0%',
      changeTone: 'gain',
      openLabel: 'Ver Fondos',
      sparkLabel: 'Fondos: +20,0\u00a0% en el periodo',
    })
    expect(oro).toMatchObject({ holdings: null, gain: '−20,00\u00a0€', tone: 'loss' })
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
    const [fondos] = accountRows(simple(state))
    // 1.000 € at the start plus 500 € put in: 1.500 € that became 1.650 €.
    expect(fondos.change).toBe('+10,0\u00a0%')
  })

  it('sin dinero puesto en el periodo no da un porcentaje, aunque se haya retirado más de lo aportado', () => {
    const fondos = accountRows(withdrawn()).find((row) => row.id === 'fondos')
    expect(fondos).toMatchObject({
      change: '—',
      sparkLabel: 'Fondos: sin porcentaje en el periodo',
    })
  })

  it('ordena por peso, ganancia o cambio, en los dos sentidos', () => {
    const rows = accountRows(simple())
    expect(sortByKey(rows, 'gain', 'asc', (row) => row).map((row) => row.id)).toEqual([
      'oro',
      'fondos',
    ])
    expect(sortByKey(rows, 'weight', 'desc', (row) => row).map((row) => row.id)).toEqual([
      'fondos',
      'oro',
    ])
    expect(sortLabel('change', 'asc')).toBe('% cambio · menor a mayor')
  })

  it.each([
    ['asc', ['baja', 'sube', 'sin dato']],
    ['desc', ['sube', 'baja', 'sin dato']],
  ] as const)('por cambio (%s), la cuenta sin porcentaje va al final', (direction, order) => {
    const [row] = accountRows(withdrawn()).filter(({ change }) => change === '—')
    const rows = [
      { ...row, id: 'sin dato' },
      { ...row, id: 'baja', changeValue: -5 },
      { ...row, id: 'sube', changeValue: 5 },
    ]
    expect(sortByKey(rows, 'change', direction, (item) => item).map(({ id }) => id)).toEqual(order)
  })
})

describe('feeRows', () => {
  it('suma las comisiones del año hasta el mes y las compara con lo aportado', () => {
    expect(feeRows(portfolio(), 3, 2400)).toEqual([
      { label: 'Pagadas en 2026', value: '3,50\u00a0€', tone: 'neutral' },
      { label: 'Sobre lo aportado', value: '0,15\u00a0%', tone: 'neutral' },
    ])
  })

  it('no cuenta las de meses posteriores ni las de otro año', () => {
    const state = portfolio({
      transactions: [
        buy('a', 'Fondos', '2026-01-10', 1, 100, 'VWCE', 1),
        buy('b', 'Fondos', '2026-05-10', 1, 100, 'VWCE', 4),
        buy('c', 'Fondos', '2025-01-10', 1, 100, 'VWCE', 8),
      ],
    })
    expect(feeRows(state, 3, 0)[0].value).toBe('1,00\u00a0€')
    expect(feeRows(state, 3, 0)[1].value).toBe('—')
  })

  it('una compra de fin de año que cuenta en enero paga su comisión en el año siguiente', () => {
    const transactions = [
      { ...buy('a', 'Fondos', '2026-12-30', 1, 100, 'VWCE', 5), month: 1 as Month },
    ]
    expect(feeRows(portfolio({ year: 2026, transactions }), 3, 100)).toEqual([])
    expect(feeRows(portfolio({ year: 2027, transactions }), 3, 100)[0]).toMatchObject({
      label: 'Pagadas en 2027',
      value: '5,00\u00a0€',
    })
  })
})

describe('quoteNotice', () => {
  const at = (status: 'fresh' | 'stale') => ({
    status,
    label: '',
    tone: 'gain' as const,
    latest: '2026-10-09T15:45:00.000Z',
  })

  it('con todo al día, solo dice de cuándo es el último precio', () => {
    expect(quoteNotice(at('fresh'), 'Europe/Madrid')).toEqual({
      late: false,
      text: '9 oct, 17:45',
      short: '9 oct, 17:45',
      title: 'Cotizaciones del 9 oct, 17:45',
    })
  })

  it('con alguna atrasada, avisa de que se usa el último precio válido', () => {
    expect(quoteNotice(at('stale'), 'Europe/Madrid')).toEqual({
      late: true,
      text: 'Cotizaciones retrasadas · último precio del 9 oct, 17:45',
      short: 'Retrasadas · 9 oct, 17:45',
      title: 'Alguna cotización llega con retraso: se muestra el último precio válido',
    })
  })

  it('sin cotizaciones no hay nada que decir', () => {
    expect(quoteNotice(null)).toBeNull()
  })
})

describe('periodOptions', () => {
  it('en el año en curso llega hasta el mes de hoy', () => {
    const options = periodOptions(2026, new Date(2026, 2, 20))
    expect(options.map((option) => option.label)).toEqual(['Enero', 'Febrero', 'Marzo'])
    expect(options.at(-1)).toEqual({ value: 3, label: 'Marzo', latest: true })
  })

  it('un año cerrado ofrece los doce meses', () => {
    const options = periodOptions(2025, new Date(2026, 2, 20))
    expect(options).toHaveLength(12)
    expect(options.at(-1)?.latest).toBe(true)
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

  it('no mira más allá del mes de análisis', () => {
    expect(twrSeries(closes(), 2).at(-1)).toBeCloseTo(0, 6)
  })
})

describe('el gráfico y la peor caída en euros', () => {
  it('en euros no marca la caída: solo tiene sentido sobre la TWR', () => {
    const drawdown = { peak: 1, trough: 2, recovery: null, depth: -0.2 }
    expect(portfolioChart(simple(), 'simple', [], drawdown).drop).toBeNull()
    const vm = buildInvestmentDashboardViewModel(portfolio(), 3, 'twr')
    expect(portfolioChart(vm, 'twr', [0, 10, -12, -5], drawdown).drop?.text).toBe('−20,0\u00a0%')
  })
})
