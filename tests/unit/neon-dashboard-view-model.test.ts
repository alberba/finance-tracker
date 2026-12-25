import { describe, expect, it } from 'vitest'

import {
  buildNeonDashboardViewModel,
  parseDashboardRange,
} from '../../src/neon/dashboard/view-model'
import type { Month } from '../../src/lib/month'
import type { PendingMovement, State, Transaction } from '../../src/scripts/types'

/** Thursday 9 October 2026: a month of 31 days, 9 of them gone. */
const TODAY = '2026-10-09'

let nextId = 0
function tx(
  date: string,
  type: Transaction['type'],
  amount: number,
  extra: Partial<Transaction> = {},
): Transaction {
  nextId += 1
  return {
    id: `tx-${nextId}`,
    date,
    month: Number(date.slice(5, 7)) as Transaction['month'],
    type,
    accountId: 'bank',
    categoryId: type === 'expense' ? 'Súper' : type === 'income' ? 'Nómina' : 'Fondos',
    description: `${type} ${date}`,
    amount,
    ...extra,
  }
}

function state(overrides: Partial<State> = {}): State {
  return {
    year: 2026,
    currency: 'EUR',
    accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 10000 }],
    transactions: [],
    wealthSnapshots: [],
    budgetCells: [],
    goals: [],
    contributions: [],
    instruments: [],
    quotes: {},
    categories: [
      { id: 'Súper', kind: 'expense', name: 'Súper', sortOrder: 0 },
      { id: 'Casa', kind: 'expense', name: 'Casa', sortOrder: 1 },
      { id: 'Ocio', kind: 'expense', name: 'Ocio', sortOrder: 2 },
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
    ],
    ...overrides,
  } as unknown as State
}

function pending(type: PendingMovement['type'], amount: number, description: string) {
  return {
    id: `p-${description}`,
    type,
    amount,
    description,
    occurrenceDate: '2026-10-12',
    status: 'pending',
  } as PendingMovement
}

function build(
  overrides: Partial<State> = {},
  options: Partial<Parameters<typeof buildNeonDashboardViewModel>[0]> = {},
) {
  return buildNeonDashboardViewModel({
    state: state(overrides),
    pending: [],
    range: '1a',
    today: TODAY,
    ...options,
  })
}

const OCTOBER = [
  tx('2026-10-03', 'income', 3420),
  tx('2026-10-05', 'expense', 1286.45),
  tx('2026-10-06', 'investment', 900),
  tx('2026-10-07', 'saving', 500),
]

describe('the month the dashboard shows', () => {
  it('is the current month while the configured year is this one', () => {
    const vm = build()
    expect(vm.month.name).toBe('Octubre')
    expect(vm.month.status).toBe('')
  })

  it('is December, closed, for a past year', () => {
    const vm = build({ year: 2025 })
    expect(vm.month.status).toBe('Mes cerrado')
  })

  it('is January, still to start, for a coming year', () => {
    const vm = build({ year: 2027 })
    expect(vm.month.status).toBe('Mes por empezar')
  })
})

describe('«Te quedan»', () => {
  it('is named in the past once the month is closed', () => {
    expect(build().month.leftLabel).toBe('Te quedan')
    expect(build({ year: 2027 }).month.leftLabel).toBe('Te quedan')
    expect(build({ year: 2025 }).month.leftLabel).toBe('Te quedaron')
  })

  it('is what came in minus expenses and investment; a saving only moves money', () => {
    const vm = build({ transactions: OCTOBER })
    expect(vm.month.left).toEqual({ text: '1.233,55 €', tone: 'neutral' })
    expect(vm.month.income).toBe('3.420,00 €')
  })

  it('only counts the shown month of the shown year', () => {
    const vm = build({
      transactions: [...OCTOBER, tx('2025-10-04', 'expense', 100), tx('2026-09-30', 'expense', 50)],
    })
    expect(vm.month.left.text).toBe('1.233,55 €')
  })

  it('goes into loss when the month spent more than came in', () => {
    const vm = build({ transactions: [tx('2026-10-02', 'expense', 40)] })
    expect(vm.month.left).toEqual({ text: '−40,00 €', tone: 'loss' })
  })

  it('splits the income into expenses, investment and unspent', () => {
    const vm = build({ transactions: OCTOBER })
    expect(vm.month.split?.segments.map(({ key, weight }) => [key, weight])).toEqual([
      ['expense', 37.62],
      ['investment', 26.32],
      ['unspent', 36.07],
    ])
    expect(vm.month.split?.label).toBe(
      'Reparto de los ingresos: gastos 37,6 %, inversión 26,3 %, sin gastar 36,1 %',
    )
  })

  it('has no split without income', () => {
    expect(build().month.split).toBeNull()
  })

  it('tells the pending amount and count in the note', () => {
    const vm = build(
      { transactions: OCTOBER },
      { pending: [pending('expense', 17.99, 'Spotify'), pending('investment', 600, 'DCA')] },
    )
    expect(vm.month.pendingNote).toBe('−617,99 € por confirmar')
  })

  it('leaves out of the note what is pending from other months', () => {
    const september = {
      ...pending('expense', 850, 'Alquiler'),
      occurrenceDate: '2026-09-30',
    }
    const lastYear = { ...pending('income', 2000, 'Nómina'), occurrenceDate: '2025-10-28' }
    const countsInOctober = {
      ...pending('expense', 40, 'Luz'),
      occurrenceDate: '2026-09-30',
      accountingMonth: 10 as Month,
    }

    const mixed = build({}, { pending: [september, lastYear, countsInOctober] })
    expect(mixed.month.pendingNote).toBe('−40,00 € por confirmar')
    expect(mixed.pending.note).toBe('3 por confirmar')

    const older = build({}, { pending: [september, lastYear] })
    expect(older.month.pendingNote).toBeNull()
    expect(older.pending.note).toBe('2 por confirmar')
  })
})

describe('the month rows', () => {
  it('give income, expenses and investment with the last six months scaled to the highest', () => {
    const vm = build({
      transactions: [
        ...OCTOBER,
        tx('2026-09-04', 'expense', 2572.9),
        tx('2026-05-04', 'expense', 643.23),
      ],
    })
    expect(vm.month.rows.map((row) => [row.kind, row.amount])).toEqual([
      ['income', '+3.420,00 €'],
      ['expense', '−1.286,45 €'],
      ['investment', '−900,00 €'],
    ])
    const expense = vm.month.rows[1]
    expect(expense.bars.map((bar) => [bar.month, bar.height])).toEqual([
      ['may', 25],
      ['jun', 0],
      ['jul', 0],
      ['ago', 0],
      ['sep', 100],
      ['oct', 50],
    ])
    expect(expense.bars.at(-1)?.current).toBe(true)
  })
})

describe('a month that sold more than it bought', () => {
  const vm = build({
    transactions: [
      tx('2026-09-06', 'investment', 400),
      tx('2026-10-05', 'expense', 100),
      tx('2026-10-08', 'investment', -500, { description: 'Venta IWDA' }),
    ],
  })

  it('shows the sale as money in, without a bar of negative height', () => {
    const investment = vm.month.rows[2]
    expect(investment.amount).toBe('+500,00 €')
    expect(investment.bars.map((bar) => bar.height)).toEqual([0, 0, 0, 0, 100, 0])
  })

  it('lists the sale with a plus', () => {
    expect(vm.recent.items[0]).toMatchObject({
      description: 'Venta IWDA',
      amount: '+500,00 €',
    })
  })
})

describe('the spending pace', () => {
  it('compares with the previous month up to the same day', () => {
    const vm = build({
      transactions: [
        tx('2026-10-02', 'expense', 459),
        tx('2026-09-05', 'expense', 500),
        // After the 9th: it does not count yet.
        tx('2026-09-20', 'expense', 900),
      ],
    })
    expect(vm.month.pace).toEqual({
      lead: 'Llevas un ',
      emphasis: '8,2 % menos',
      tail: ' de gasto que a estas alturas de septiembre.',
      tone: 'gain',
    })
  })

  it('reads more spending as a loss, and compares whole months once closed', () => {
    const vm = build({
      year: 2025,
      transactions: [tx('2025-12-20', 'expense', 220), tx('2025-11-28', 'expense', 200)],
    })
    expect(vm.month.pace).toEqual({
      lead: 'Gastaste un ',
      emphasis: '10,0 % más',
      tail: ' que en noviembre.',
      tone: 'loss',
    })
  })

  it('reaches back to December of the previous year in January', () => {
    const vm = build(
      {
        year: 2027,
        transactions: [tx('2027-01-02', 'expense', 50), tx('2026-12-01', 'expense', 100)],
      },
      { today: '2027-01-05' },
    )
    expect(vm.month.pace?.tail).toBe(' de gasto que a estas alturas de diciembre.')
    expect(vm.month.pace?.emphasis).toBe('50,0 % menos')
  })

  it('counts an expense of the month dated at the end of the one before', () => {
    const vm = build({
      transactions: [
        tx('2026-09-28', 'expense', 800, { month: 10 }),
        tx('2026-10-05', 'expense', 100),
        tx('2026-09-05', 'expense', 500),
      ],
    })
    expect(vm.month.pace).toMatchObject({ emphasis: '80,0 % más', tone: 'loss' })
    // It adds up from the first day of the chart, not all of it today.
    expect(vm.month.paceChart?.current.values).toEqual([
      800, 800, 800, 800, 900, 900, 900, 900, 900,
    ])
  })

  it('is absent when the previous month spent nothing', () => {
    expect(build({ transactions: OCTOBER }).month.pace).toBeNull()
  })
})

describe('«Por confirmar»', () => {
  it('shows three, with the signed amount, and counts the rest', () => {
    const vm = build(
      {},
      {
        pending: [
          pending('expense', 17.99, 'Spotify'),
          pending('income', 100, 'Devolución'),
          pending('expense', 39.9, 'Gimnasio'),
          pending('investment', 600, 'DCA'),
        ],
      },
    )
    expect(vm.pending.count).toBe(4)
    expect(vm.pending.items.map((item) => [item.description, item.amount])).toEqual([
      ['Spotify', '−17,99 €'],
      ['Devolución', '+100,00 €'],
      ['Gimnasio', '−39,90 €'],
      ['DCA', '−600,00 €'],
    ])
    expect(vm.pending.items[0].due).toBe('vence el 12 oct')
    // Every one goes to the card, which shows the ones that fit.
    expect(vm.pending.moreLabel).toBeNull()
  })
})

describe('Patrimonio', () => {
  const months = (values: number[]): State['wealthSnapshots'] =>
    values.map((value, index) => ({
      id: `snap-2026-${String(index + 1).padStart(2, '0')}`,
      year: 2026,
      month: (index + 1) as State['wealthSnapshots'][number]['month'],
      balances: { bank: value },
    }))

  it('gives the net worth with its change this month and since the start of the range', () => {
    const vm = build({
      wealthSnapshots: months([100000, 0, 0, 0, 0, 0, 0, 0, 146180.37, 148320.57]),
    })
    expect(vm.wealth.value).toBe('148.320,57 €')
    expect(vm.wealth.monthChange).toEqual({ text: '+2.140,20 € (+1,5 %)', tone: 'gain' })
    expect(vm.wealth.periodChange).toEqual({
      text: '+48,3 %',
      tone: 'gain',
      // The records start in January: the range does not reach twelve months back.
      label: 'desde enero',
    })
  })

  it('measures the change from the first month the range draws, and drops it on «1m»', () => {
    const wealthSnapshots = months([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => n * 1000))
    // 3m: July (7.000) to October (10.000).
    expect(build({ wealthSnapshots }, { range: '3m' }).wealth.periodChange).toEqual({
      text: '+42,9 %',
      tone: 'gain',
      label: 'en 3 meses',
    })
    expect(build({ wealthSnapshots }, { range: '6m' }).wealth.periodChange?.label).toBe(
      'en 6 meses',
    )
    expect(build({ wealthSnapshots }, { range: '1m' }).wealth.periodChange).toBeNull()
  })

  it('gives each point its own two changes, also for a screen reader', () => {
    const wealthSnapshots = months([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => n * 1000))
    const { steps, chart } = build({ wealthSnapshots }, { range: '3m' }).wealth
    // July opens the range: its month change is against June, nothing since July yet.
    expect(steps[0]).toEqual({
      month: { text: '+1.000,00 € (+16,7 %)', tone: 'gain', label: 'en julio' },
      period: null,
    })
    expect(steps[1].period).toEqual({ text: '+14,3 %', tone: 'gain', label: 'desde julio' })
    expect(chart.readings[1].note).toBe('+1.000,00 € (+14,3 %) en agosto, +14,3 % desde julio')
  })

  it('tones a change of zero as neutral', () => {
    const vm = build({ wealthSnapshots: months([1000, 1000]) })
    expect(vm.wealth.monthChange?.tone).toBe('neutral')
  })

  it('draws the range picked: two months, four, seven or, with no more records, the year so far', () => {
    const wealthSnapshots = months([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => n * 1000))
    expect(build({ wealthSnapshots }, { range: '1m' }).wealth.chart.labels).toEqual(['sep', 'oct'])
    expect(build({ wealthSnapshots }, { range: '3m' }).wealth.chart.labels).toEqual([
      'jul',
      'ago',
      'sep',
      'oct',
    ])
    expect(build({ wealthSnapshots }, { range: '6m' }).wealth.chart.labels).toHaveLength(7)
    expect(build({ wealthSnapshots }, { range: '1a' }).wealth.chart.labels).toHaveLength(10)
  })

  it('starts the range at a month picked by hand, up to today', () => {
    const wealthSnapshots = months([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => n * 1000))
    const vm = build({ wealthSnapshots }, { range: 'from-2026-5' })
    expect(vm.rangeLabel).toBe('desde mayo')
    expect(vm.rangeSpan).toBe('may – oct 2026')
    expect(vm.wealth.chart.labels).toEqual(['may', 'jun', 'jul', 'ago', 'sep', 'oct'])
    // May (5.000) to October (10.000).
    expect(vm.wealth.periodChange).toEqual({ text: '+100,0 %', tone: 'gain', label: 'desde mayo' })
  })

  it('accepts a month and year or starts in January when given a year alone', () => {
    const { rangeBounds } = build({ transactions: [tx('2025-02-10', 'income', 100)] })
    expect(parseDashboardRange('05/2025', rangeBounds)).toBe('from-2025-5')
    expect(parseDashboardRange('2025', rangeBounds)).toBe('from-2025-1')
    expect(parseDashboardRange('11/2026', rangeBounds)).toBeNull()
    expect(parseDashboardRange('13/2025', rangeBounds)).toBeNull()
    expect(parseDashboardRange('2024', rangeBounds)).toBeNull()
  })

  it('uses each year’s balances and movements for both charts across January', () => {
    const vm = build(
      {
        wealthSnapshots: [
          {
            id: 'snap-2025-12',
            year: 2025,
            month: 12,
            balances: { bank: 450, fund: 100 },
          },
          { id: 'snap-2026-01', year: 2026, month: 1, balances: { bank: 600, fund: 150 } },
        ],
        accounts: [
          { id: 'bank', kind: 'cash', name: 'Banco', openingBalance: 10000 },
          { id: 'fund', kind: 'investment', name: 'Fondo', openingBalance: 0 },
        ],
        transactions: [tx('2025-02-15', 'income', 900)],
      },
      { range: 'from-2025-12', today: '2026-02-10' },
    )
    expect(vm.rangeLabel).toBe('desde diciembre 2025')
    expect(vm.rangeSpan).toBe('dic 2025 – feb 2026')
    expect(vm.wealth.chart.labels).toEqual(['dic 2025', 'ene 2026', 'feb 2026'])
    expect(vm.wealth.chart.readings.map(({ value }) => value)).toEqual([
      '550,00 €',
      '750,00 €',
      '750,00 €',
    ])
    expect(vm.investments.chart.readings.map(({ value }) => value)).toEqual([
      '100,00 €',
      '150,00 €',
      '150,00 €',
    ])
  })

  it('names the evolution for screen readers', () => {
    const vm = build(
      { wealthSnapshots: months([1000, 1500]) },
      { today: '2026-02-10', range: '1m' },
    )
    expect(vm.wealth.chart.label).toBe(
      'Evolución del patrimonio de enero a febrero: de 1.000,00 € a 1.500,00 €',
    )
  })
})

describe('the recent movements', () => {
  const transactions = [
    tx('2026-10-01', 'expense', 650, { description: 'Alquiler', categoryId: 'Casa' }),
    tx('2026-10-03', 'income', 3420, { description: 'Nómina' }),
    tx('2026-10-08', 'investment', 300, { description: 'Compra IWDA' }),
    tx('2026-10-07', 'saving', 200, { description: 'Hucha' }),
    tx('2026-09-30', 'expense', 10, { description: 'Septiembre' }),
  ]

  it('lists the month, newest first, signed by effect and with a saving unsigned', () => {
    const vm = build({ transactions })
    expect(vm.recent.items.map((item) => [item.description, item.amount, item.date])).toEqual([
      ['Compra IWDA', '−300,00 €', '8 oct'],
      ['Hucha', '200,00 €', '7 oct'],
      ['Nómina', '+3.420,00 €', '3 oct'],
      ['Alquiler', '−650,00 €', '1 oct'],
    ])
  })
})

describe('Gasto por categoría', () => {
  // October 2026 is the dashboard period these limits are read against.
  const budget = (expense: Record<string, number>): State['budgetCells'] =>
    Object.entries(expense).map(([categoryId, limit]) => ({
      categoryId,
      year: 2026,
      month: 10 as Month,
      amount: limit,
    }))

  it('measures what each category spent against its limit, biggest first', () => {
    const vm = build({
      budgetCells: budget({ Súper: 400, Casa: 650, Ocio: 100 }),
      transactions: [
        tx('2026-10-02', 'expense', 214.8, { categoryId: 'Súper' }),
        tx('2026-10-01', 'expense', 650, { categoryId: 'Casa' }),
        tx('2026-10-04', 'expense', 125, { categoryId: 'Ocio' }),
      ],
    } as Partial<State>)
    expect(
      vm.categories.map(({ category, spent, limit, width, over }) => [
        category,
        spent,
        limit,
        width,
        over,
      ]),
    ).toEqual([
      ['Casa', '650,00 €', '650,00 €', 100, false],
      ['Súper', '214,80 €', '400,00 €', 53.7, false],
      ['Ocio', '125,00 €', '100,00 €', 100, true],
    ])
  })

  it('keeps a category without a limit, with no bar', () => {
    const vm = build({ transactions: [tx('2026-10-02', 'expense', 20, { categoryId: 'Ocio' })] })
    expect(vm.categories).toEqual([
      { category: 'Ocio', spent: '20,00 €', limit: null, width: 0, over: false },
    ])
  })
})

describe('Objetivos', () => {
  it('lists the defined net worth goals with progress and what is left', () => {
    const vm = build({
      goals: [
        {
          id: 'goal-short',
          key: 'short',
          categoryId: null,
          name: 'Fondo de emergencia',
          targetYear: 2027,
          targetAmount: 20000,
        },
        {
          id: 'goal-medium',
          key: 'medium',
          categoryId: null,
          name: 'Colchón',
          targetYear: 2026,
          targetAmount: 5000,
        },
      ],
    })
    expect(
      vm.goals.map(({ name, progress, width, detail }) => [name, progress, width, detail]),
    ).toEqual([
      ['Fondo de emergencia', '50 %', 50, 'de 20.000,00 € · para 2027'],
      ['Colchón', '100 %', 100, 'Objetivo alcanzado'],
    ])
  })

  it('lists the savings goals the user creates, with their deadline when they have one', () => {
    const goal = { key: 'custom', categoryId: 'Viaje', targetAmount: 2000 }
    const vm = build({
      goals: [
        { ...goal, id: 'g-1', name: 'Japón', targetYear: 2027, targetMonth: 3 },
        { ...goal, id: 'g-2', name: 'Sin prisa' },
      ] as State['goals'],
      transactions: [tx('2026-10-02', 'saving', 500, { categoryId: 'Viaje' })],
    })
    expect(vm.goals.map(({ name, progress, detail }) => [name, progress, detail])).toEqual([
      ['Japón', '25 %', 'de 2.000,00 € · para mar 2027'],
      ['Sin prisa', '25 %', 'de 2.000,00 €'],
    ])
  })

  it('leaves out the goals still to define', () => {
    expect(build().goals).toEqual([])
  })
})

describe('Inversiones', () => {
  it('is empty without a portfolio', () => {
    expect(build().investments.empty).toBe(true)
  })

  it('splits the portfolio by position, the fifth and later as «Otros»', () => {
    const assets = [5000, 2000, 1500, 1000, 300, 200].map((value, index) => ({
      id: `asset-${index}`,
      kind: 'investment' as const,
      name: `Fondo ${index + 1}`,
      openingBalance: value,
    }))
    const vm = build({ accounts: assets })
    expect(vm.investments.empty).toBe(false)
    expect(vm.investments.value).toBe('10.000,00 €')
    expect(vm.investments.positions.map(({ name, share }) => [name, share])).toEqual([
      ['Fondo 1', '50,0 %'],
      ['Fondo 2', '20,0 %'],
      ['Fondo 3', '15,0 %'],
      ['Fondo 4', '10,0 %'],
      ['Otros', '5,0 %'],
    ])
  })

  it('counts the opening balance as capital put in', () => {
    const assets = [
      { id: 'asset-0', kind: 'investment' as const, name: 'Fondo', openingBalance: 4000 },
    ]
    const vm = build({ accounts: assets })
    expect(vm.investments.invested).toBe('4.000,00\u00a0€')
  })
})

describe('los atajos cruzan el año', () => {
  const close = (year: number, month: number, balances: Record<string, number>) => ({
    id: `snap-${year}-${month}`,
    year,
    month: month as Month,
    balances,
  })
  /** The bank grows 100 € a month from 1.000 € in January 2025. */
  const twoYears = (until: { year: number; month: number }): State['wealthSnapshots'] =>
    Array.from({ length: (until.year - 2025) * 12 + until.month }, (_, index) =>
      close(2025 + Math.floor(index / 12), (index % 12) + 1, { bank: 1000 + index * 100 }),
    )
  const january = { year: 2027, wealthSnapshots: twoYears({ year: 2027, month: 1 }) }
  const JANUARY = { today: '2027-01-02' }

  it('el 2 de enero compara el mes con diciembre y dibuja los doce meses anteriores', () => {
    const vm = build(january, JANUARY)
    expect(vm.wealth.monthChange).toEqual({ text: '+100,00 € (+3,0 %)', tone: 'gain' })
    expect(vm.wealth.chart.readings).toHaveLength(13)
    expect(vm.wealth.chart.readings[0]).toMatchObject({ name: 'Enero 2026', value: '2.200,00 €' })
    expect(vm.wealth.chart.readings.at(-1)?.name).toBe('Enero 2027')
    expect(vm.wealth.periodChange).toEqual({ text: '+54,5 %', tone: 'gain', label: 'en 12 meses' })
  })

  it.each([
    ['1m', JANUARY.today, 'dic 2026 – ene 2027', ['dic 26', 'ene 27']],
    ['3m', JANUARY.today, 'oct 2026 – ene 2027', ['oct 26', 'nov 26', 'dic 26', 'ene 27']],
    ['3m', '2027-02-15', 'nov 2026 – feb 2027', ['nov 26', 'dic 26', 'ene 27', 'feb 27']],
  ] as const)('«%s» el %s va de %s, en el eje y en el selector', (range, today, span, labels) => {
    const vm = build(january, { range, today })
    expect(vm.wealth.chart.labels).toEqual(labels)
    expect(vm.rangeSpan).toBe(span)
    expect(vm.rangeOptions.find(({ value }) => value === range)?.span).toBe(span)
  })

  it('en diciembre las cifras del mes no cambian y «último año» suma el diciembre anterior', () => {
    const vm = build(
      { wealthSnapshots: twoYears({ year: 2026, month: 12 }) },
      { today: '2026-12-24' },
    )
    expect(vm.wealth.monthChange).toEqual({ text: '+100,00 € (+3,1 %)', tone: 'gain' })
    expect(vm.wealth.chart.readings).toHaveLength(13)
    expect(vm.rangeSpan).toBe('dic 2025 – dic 2026')
  })

  it('quien empezó en noviembre ve la serie desde noviembre, sin ceros ni un cambio a doce meses', () => {
    const vm = build(
      {
        year: 2027,
        accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 0 }],
        transactions: [tx('2026-11-10', 'income', 1000), tx('2026-12-10', 'income', 500)],
      },
      JANUARY,
    )
    expect(vm.wealth.chart.readings.map(({ value }) => value)).toEqual([
      '1.000,00 €',
      '1.500,00 €',
      '1.500,00 €',
    ])
    expect(vm.wealth.periodChange).toEqual({
      text: '+50,0 %',
      tone: 'gain',
      label: 'desde noviembre 2026',
    })
    expect(vm.rangeSpan).toBe('nov 2026 – ene 2027')
  })

  it('en diciembre tampoco dibuja a cero los meses de este año sin datos', () => {
    const vm = build(
      {
        accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 0 }],
        transactions: [tx('2026-10-10', 'income', 1000), tx('2026-11-10', 'income', 500)],
      },
      { today: '2026-12-24' },
    )
    expect(vm.wealth.chart.labels).toEqual(['oct', 'nov', 'dic'])
    expect(vm.wealth.periodChange).toEqual({
      text: '+50,0 %',
      tone: 'gain',
      label: 'desde octubre',
    })
  })

  it('no repite el saldo inicial en los meses anteriores al primer apunte', () => {
    const vm = build({ year: 2027, transactions: [tx('2026-11-10', 'income', 100)] }, JANUARY)
    expect(vm.wealth.chart.labels).toEqual(['nov 26', 'dic 26', 'ene 27'])
  })

  it('con un solo mes de datos no hay gráfica ni cambio del mes', () => {
    const vm = build(
      {
        year: 2027,
        accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 0 }],
        transactions: [tx('2027-01-01', 'income', 1000)],
      },
      JANUARY,
    )
    expect(vm.wealth.value).toBe('1.000,00 €')
    expect(vm.wealth.chart.line).toBe('')
    expect(vm.wealth.monthChange).toBeNull()
    expect(vm.wealth.periodChange).toBeNull()
  })

  const fund = [
    { id: 'bank', kind: 'cash', name: 'Banco', openingBalance: 0 },
    { id: 'fund', kind: 'investment', name: 'Fondo', openingBalance: 0 },
  ] as unknown as State['accounts']
  const buy = (date: string, amount: number) =>
    tx(date, 'investment', amount, { destinationAccountId: 'fund' })

  it('una aportación no se lee como ganancia de la cartera a los dos lados de enero', () => {
    const vm = build(
      {
        year: 2027,
        accounts: fund,
        transactions: [buy('2026-11-05', 1000), buy('2026-12-05', 500), buy('2027-01-02', 300)],
        wealthSnapshots: [close(2026, 11, { fund: 1100 }), close(2026, 12, { fund: 1650 })],
      },
      JANUARY,
    )
    expect(vm.investments.chart.readings.map(({ name, value }) => [name, value])).toEqual([
      ['Noviembre 2026', '1.100,00 €'],
      ['Diciembre 2026', '1.650,00 €'],
      ['Enero 2027', '1.950,00 €'],
    ])
    expect(vm.investments.gains).toEqual({
      values: [100, 150, 150],
      texts: ['+100,00 € (+10,0 %)', '+150,00 € (+10,0 %)', '+150,00 € (+8,3 %)'],
      invested: ['1.000,00 €', '1.500,00 €', '1.800,00 €'],
    })
  })

  it('con más retirado que aportado, cada punto da la ganancia en euros sin porcentaje', () => {
    const vm = build(
      {
        year: 2027,
        accounts: fund,
        transactions: [
          buy('2026-11-05', 1000),
          tx('2026-12-05', 'investment', -3000, { destinationAccountId: 'fund', side: 'sell' }),
        ],
        wealthSnapshots: [
          close(2026, 11, { fund: 1100 }),
          close(2026, 12, { fund: 500 }),
          close(2027, 1, { fund: 500 }),
        ],
      },
      JANUARY,
    )
    expect(vm.investments.gains?.texts).toEqual([
      '+100,00\u00a0€ (+10,0\u00a0%)',
      '+2.500,00\u00a0€',
      '+2.500,00\u00a0€',
    ])
  })

  it('«Inicio» solo abre la cartera cuando no hay meses de un año anterior', () => {
    const accounts = [
      { id: 'fund', kind: 'investment', name: 'Fondo', openingBalance: 4000 },
    ] as unknown as State['accounts']
    const first = (overrides: Partial<State>) =>
      build({ year: 2027, accounts, ...overrides }, JANUARY).investments.chart.readings[0]?.name
    expect(first({})).toBe('Inicio')
    expect(first({ wealthSnapshots: [close(2026, 12, { fund: 4100 })] })).toBe('Diciembre 2026')
  })

  it('un rango a medida conserva sus meses sin saldo y sus fechas completas', () => {
    const vm = build(
      {
        year: 2027,
        accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 0 }],
        transactions: [tx('2026-11-10', 'income', 1000)],
      },
      { ...JANUARY, range: 'from-2026-10' },
    )
    expect(vm.wealth.chart.labels).toEqual(['oct 2026', 'nov 2026', 'dic 2026', 'ene 2027'])
    expect(vm.wealth.chart.readings[0].value).toBe('0,00 €')
    expect(vm.rangeLabel).toBe('desde octubre 2026')
  })
})
