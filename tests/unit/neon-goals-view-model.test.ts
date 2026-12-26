import { describe, expect, it } from 'vitest'

import type { Month } from '../../src/lib/month'
import {
  goalColumns,
  goalPlans,
  MAX_TARGET,
  monthlySaving,
  newGoalFit,
  selectedGoal,
  splitView,
} from '../../src/neon/sections/goals/view-model'
import type { Goal, State, Transaction } from '../../src/scripts/types'

/** 9 October 2026, the day the artboard is drawn on. */
const NOW = new Date(2026, 9, 9)

function saving(date: string, category: string, amount: number): Transaction {
  return {
    id: `${date}-${category}-${amount}`,
    date,
    month: Number(date.slice(5, 7)) as Month,
    type: 'saving',
    accountId: 'nomina',
    destinationAccountId: 'hucha',
    categoryId: category,
    description: category,
    amount,
  }
}

function goal(id: string, targetAmount: number, plan: Partial<Goal> = {}): Goal {
  return { id, key: `saving:${id}`, name: id, categoryId: id, targetAmount, ...plan }
}

function state(goals: Goal[], transactions: Transaction[]): State {
  return { goals, transactions } as unknown as State
}

// The four goals of the artboard, each with what it has saved so far.
const ARTBOARD = state(
  [
    goal('Fondo de emergencia', 20000, { targetYear: 2026, targetMonth: 12, monthlyAmount: 400 }),
    goal('Viaje a Japón', 4500, { targetYear: 2027, targetMonth: 3, monthlyAmount: 250 }),
    goal('Coche', 6000, { targetYear: 2028, targetMonth: 12, monthlyAmount: 150 }),
    goal('Entrada del piso', 60000, { targetYear: 2034, targetMonth: 12, monthlyAmount: 400 }),
  ],
  [
    saving('2024-01-05', 'Fondo de emergencia', 18000),
    saving('2026-01-05', 'Viaje a Japón', 2150),
    saving('2025-06-05', 'Coche', 1800),
    saving('2024-01-05', 'Entrada del piso', 24300),
  ],
)

describe('goal columns', () => {
  it('says when each goal arrives at its monthly amount and how late, the latest first', () => {
    const columns = goalColumns(goalPlans(ARTBOARD), NOW)

    expect(
      columns.map(({ name, percent, arrival, verdict, late }) => ({
        name,
        percent,
        arrival,
        verdict,
        late,
      })),
    ).toEqual([
      {
        name: 'Viaje a Japón',
        percent: '48\u00a0%',
        arrival: 'ago 2027',
        verdict: '5 meses tarde',
        late: true,
      },
      {
        name: 'Fondo de emergencia',
        percent: '90\u00a0%',
        arrival: 'mar 2027',
        verdict: '3 meses tarde',
        late: true,
      },
      {
        name: 'Coche',
        percent: '30\u00a0%',
        arrival: 'feb 2029',
        verdict: '2 meses tarde',
        late: true,
      },
      {
        name: 'Entrada del piso',
        percent: '41\u00a0%',
        arrival: 'abr 2034',
        verdict: 'A tiempo',
        late: false,
      },
    ])
  })
})

describe('the month in progress', () => {
  /** 1.200 € by March 2027 at 200 € a month, created in September, saving in `months`. */
  function trip(months: string[], createdAt = '2026-09-20T10:00:00.000Z') {
    return goalPlans(
      state(
        [
          goal('Viaje', 1200, {
            targetYear: 2027,
            targetMonth: 3,
            monthlyAmount: 200,
            createdAt,
          }),
        ],
        months.map((month) => saving(`${month}-05`, 'Viaje', 200)),
      ),
    )
  }
  const upToNovember = ['2026-10', '2026-11']
  const upToFebruary = [...upToNovember, '2026-12', '2027-01', '2027-02']

  it.each([
    ['its saving is still to come', upToNovember, new Date(2026, 11, 1), 'Justo a tiempo'],
    ['its saving is made', [...upToNovember, '2026-12'], new Date(2026, 11, 5), 'Justo a tiempo'],
    ['a whole month went by without', upToNovember, new Date(2027, 0, 1), '1 mes tarde'],
    ['it is the deadline', upToFebruary, new Date(2027, 2, 1), 'Justo a tiempo'],
    ['the deadline went by', upToFebruary, new Date(2027, 3, 1), '1 mes tarde'],
  ])('counts until it has its saving: %s', (_, months, date, verdict) => {
    const plans = trip(months)
    const [column] = goalColumns(plans, date)

    expect(column.verdict).toBe(verdict)
    // The split and the planned part of the drawing say the same.
    const [row] = splitView(plans, { Viaje: 200 }, 200, date, 'EUR').rows
    expect(row.line).toContain(verdict.toLowerCase())
    expect(column.tube.short > 0).toBe(column.late)
  })

  it('does not count for a goal created in it, even over a category with savings', () => {
    const plans = trip(upToNovember, '2026-12-01T10:00:00.000Z')

    expect(goalColumns(plans, new Date(2026, 11, 28))[0].verdict).toBe('1 mes tarde')
  })
})

describe('selected goal', () => {
  const plans = goalPlans(ARTBOARD)
  const japan = plans.find((plan) => plan.name === 'Viaje a Japón')!

  it('reads the arrival at the amount on the slider and offers the amount that arrives on time', () => {
    // 2.350 left over the 5 months to March: 470 € a month.
    expect(selectedGoal(japan, 250, NOW, 'EUR')).toMatchObject({
      arrival: 'ago 2027',
      verdict: '5 meses tarde',
      late: true,
      monthly: '250\u00a0€',
      max: 950,
      action: { label: 'Subir a 470\u00a0€', amount: 470 },
    })
    expect(selectedGoal(japan, 470, NOW, 'EUR')).toMatchObject({
      arrival: 'mar 2027',
      verdict: 'Justo a tiempo',
      action: null,
    })
  })

  it('does not offer the amount it already has in its deadline month', () => {
    const [trip] = goalPlans(
      state(
        [goal('Viaje', 1000, { targetYear: 2026, targetMonth: 10 })],
        [saving('2026-01-05', 'Viaje', 500)],
      ),
    )
    expect(selectedGoal(trip, 100, NOW, 'EUR').action).toMatchObject({ amount: 500 })
    expect(selectedGoal(trip, 500, NOW, 'EUR')).toMatchObject({ late: true, action: null })
    // Less than a euro off is only rounding.
    expect(selectedGoal(trip, 499.6, NOW, 'EUR').action).toBeNull()
    expect(selectedGoal(trip, 500.4, NOW, 'EUR').action).toBeNull()
  })

  it('reads the cents of the saved amount and does not offer to drop them', () => {
    expect(selectedGoal(japan, 470.5, NOW, 'EUR')).toMatchObject({
      monthly: '470,50\u00a0€',
      action: null,
    })
    expect(selectedGoal(japan, 470.99, NOW, 'EUR').action).toBeNull()
    expect(selectedGoal(japan, 471, NOW, 'EUR')).toMatchObject({
      monthly: '471\u00a0€',
      action: { label: 'Bajar a 470\u00a0€' },
    })
  })
})

describe('a goal out of reach', () => {
  // 1.200 € by October 2026, the month it is: at 10 € a month, ten years late.
  it.each([
    [10, 'oct 2036', '120 meses tarde', 'Llegas en oct 2036 · 120 meses tarde'],
    [9, 'Sin fecha', 'No llegas a tiempo', 'No llegas a tiempo'],
  ])('past ten years late gives no date: %i € a month', (monthly, arrival, verdict, line) => {
    const plans = goalPlans(
      state(
        [goal('Viaje', 1200, { targetYear: 2026, targetMonth: 10, monthlyAmount: monthly })],
        [],
      ),
    )
    expect(goalColumns(plans, NOW)[0]).toMatchObject({ arrival, verdict, late: true })
    expect(splitView(plans, { Viaje: monthly }, monthly, NOW, 'EUR').rows[0]).toMatchObject({
      line,
      late: true,
    })
  })

  // 1.200 € with no deadline: at 10 € a month, ten years from now.
  it.each([
    [10, 'oct 2036', 'Llegas en oct 2036'],
    [9, 'Más de 10 años', 'Llegas en más de 10 años'],
  ])('without a deadline, past ten years gives no date: %i € a month', (monthly, arrival, line) => {
    const plans = goalPlans(state([goal('Viaje', 1200, { monthlyAmount: monthly })], []))
    expect(goalColumns(plans, NOW)[0]).toMatchObject({
      arrival,
      verdict: 'Sin fecha límite',
      late: false,
    })
    expect(splitView(plans, { Viaje: monthly }, monthly, NOW, 'EUR').rows[0]).toMatchObject({
      line,
      late: false,
    })
  })
})

describe('split of the monthly saving', () => {
  const plans = goalPlans(ARTBOARD)
  const ids = Object.fromEntries(plans.map((plan) => [plan.name, plan.id]))

  it('says where each goal arrives with its share and what is left to assign', () => {
    const view = splitView(
      plans,
      { [ids['Fondo de emergencia']]: 400, [ids['Viaje a Japón']]: 470, [ids.Coche]: 150 },
      1200,
      NOW,
      'EUR',
    )

    expect(view.rows.map(({ name, line, late }) => ({ name, line, late }))).toEqual([
      { name: 'Fondo de emergencia', line: 'Llegas en mar 2027 · 3 meses tarde', late: true },
      { name: 'Viaje a Japón', line: 'Llegas en mar 2027 · justo a tiempo', late: false },
      { name: 'Coche', line: 'Llegas en feb 2029 · 2 meses tarde', late: true },
      { name: 'Entrada del piso', line: 'No avanza', late: true },
    ])
    expect(view.rest).toEqual({ label: 'Sin asignar', amount: '180\u00a0€', over: false })
    expect(view.segments.map((segment) => segment.width)).toEqual([
      (400 / 1200) * 100,
      (470 / 1200) * 100,
      (150 / 1200) * 100,
      0,
    ])
  })
})

describe('monthly saving and a new goal', () => {
  const planCells = (categoryId: string, amountForMonth: (monthIndex: number) => number) =>
    Array.from({ length: 12 }, (_, index) => ({
      categoryId,
      year: 2026,
      month: (index + 1) as Month,
      amount: amountForMonth(index),
    }))
  const budgetCells = [
    ...planCells('Hucha', (index) => (index === 9 ? 1200 : 900)),
    ...planCells('Coche', () => 150),
  ]
  const categories = [
    { id: 'Hucha', kind: 'saving' as const, name: 'Hucha', sortOrder: 0 },
    { id: 'Coche', kind: 'saving' as const, name: 'Coche', sortOrder: 1 },
  ]

  it('takes what the budget sets aside for saving this month', () => {
    expect(monthlySaving({ budgetCells, categories } as unknown as State, 2026, NOW)).toBe(1350)
    expect(monthlySaving({ budgetCells, categories } as unknown as State, 2025, NOW)).toBe(0)
  })

  it('says what a new goal needs a month and whether it fits', () => {
    expect(newGoalFit(3800, 18, 300, 'EUR')).toEqual({
      needed: 212,
      text: 'Te cabe: tu presupuesto deja 300\u00a0€ libres al mes.',
      fits: true,
    })
    expect(newGoalFit(3800, 18, 150, 'EUR')).toEqual({
      needed: 212,
      text: 'No te cabe: tu presupuesto deja 150\u00a0€ libres al mes y faltan 62\u00a0€.',
      fits: false,
    })
    expect(newGoalFit(0, 18, 150, 'EUR')).toBeNull()
  })

  it('refuses a target above the maximum', () => {
    expect(newGoalFit(MAX_TARGET + 1, 18, 300, 'EUR')).toMatchObject({ needed: 0, fits: false })
  })
})
