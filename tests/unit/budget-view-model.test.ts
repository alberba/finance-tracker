import { describe, expect, it } from 'vitest'

import {
  buildBudgetViewModel,
  cellBar,
  defaultWindowStart,
  moveWindow,
  previousPlan,
  repeatYear,
} from '../../src/domain/budget/view-model'
import { ALL_MONTHS, monthIndex, type Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'

/** 3 October 2026: January to September are closed, October is in progress. */
const NOW = new Date(2026, 9, 3)
const OCTOBER = 10

function planCells(
  categoryId: string,
  year: number,
  value: number,
  overrides: Record<number, number> = {},
): State['budgetCells'] {
  return Array.from({ length: 12 }, (_, month) => ({
    categoryId,
    year,
    month: (month + 1) as Month,
    amount: overrides[month] ?? value,
  }))
}

function tx(type: string, category: string, month: number, amount: number) {
  return {
    id: `${type}-${category}-${month}-${amount}`,
    date: `2026-${String(month).padStart(2, '0')}-01`,
    type,
    categoryId: category,
    month,
    amount,
  }
}

function state(overrides: Partial<State> = {}): State {
  const year = overrides.year ?? 2026
  return {
    year,
    categories: [
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
      { id: 'Ocio', kind: 'expense', name: 'Ocio', sortOrder: 1 },
      { id: 'Hucha', kind: 'saving', name: 'Hucha', sortOrder: 0 },
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
    ],
    budgetCells: [
      ...planCells('Nómina', year, 2000),
      ...planCells('Comida', year, 300),
      ...planCells('Ocio', year, 100, { 11: 250 }),
      ...planCells('Hucha', year, 150),
      ...planCells('Fondos', year, 200),
    ],
    transactions: [
      tx('expense', 'Comida', 1, 280),
      tx('expense', 'Comida', 2, 320.5),
      tx('expense', 'Comida', OCTOBER, 40),
      tx('expense', 'Ocio', 1, 150),
      tx('income', 'Nómina', 1, 1900),
    ],
    ...overrides,
  } as unknown as State
}

describe('monthly average', () => {
  /** What Comida averages at `now` with these movements. */
  const average = (transactions: unknown[], now = NOW) =>
    buildBudgetViewModel(state({ transactions: transactions as State['transactions'] }), now).types
      .expense.rows[0].average

  const inYear = (year: number, ...movement: Parameters<typeof tx>) => {
    const row = tx(...movement)
    return { ...row, id: `${row.id}-${year}`, date: row.date.replace('2026', String(year)) }
  }

  it('starts the month after the first movement of the category; from there, one without counts as 0', () => {
    const others = [inYear(2021, 'investment', 'Fondos', 5, 900), tx('expense', 'Ocio', 1, 50)]
    // June may be a partial month: July, August and September.
    expect(
      average([...others, tx('expense', 'Comida', 6, 20), tx('expense', 'Comida', 8, 300)]),
    ).toBe(100)
  })

  it('needs three complete months', () => {
    expect(average([tx('expense', 'Comida', 7, 300), tx('expense', 'Comida', 8, 300)])).toBeNull()
  })

  it('completes them with the last ones of the year before, which count too', () => {
    const rent = [10, 11, 12].map((month) => inYear(2025, 'expense', 'Comida', month, 600))
    const february = new Date(2026, 1, 5)
    expect(average([...rent, tx('expense', 'Comida', 1, 300)], february)).toBe(500)
    expect(average([...rent.slice(1), tx('expense', 'Comida', 1, 300)], february)).toBeNull()
  })

  it('is not started by an opening, which declares titles held from before', () => {
    const fund = [
      { ...tx('investment', 'Fondos', 1, 0), side: 'opening' },
      ...[6, 7, 8, 9].map((month) => tx('investment', 'Fondos', month, 200)),
    ]
    const view = buildBudgetViewModel(
      state({ transactions: fund as unknown as State['transactions'] }),
      NOW,
    )
    expect(view.types.investment.rows[0].average).toBe(200)
  })
})

describe('repeatYear', () => {
  const months = (amount: number, others: Record<number, number> = {}) =>
    ALL_MONTHS.map((month) => others[month] ?? amount)

  it('keeps a one-off in its month and the usual amount in the rest', () => {
    expect(repeatYear(months(300), 1)).toEqual(months(300))
    expect(repeatYear(months(300, { 12: 500 }), 1)).toEqual(months(300, { 12: 500 }))
    expect(repeatYear(months(0, { 1: 600 }), 1)).toEqual(months(0, { 1: 600 }))
    expect(repeatYear(months(0, { 12: 300 }), 1)).toEqual(months(0, { 12: 300 }))
    expect(repeatYear(months(0, { 1: 600, 7: 600 }), 1)).toEqual(months(0, { 1: 600, 7: 600 }))
  })

  it('takes a raise for the whole year, also one made in February', () => {
    const raised = ALL_MONTHS.map((month) => (month < 7 ? 300 : 320))
    expect(repeatYear(raised, 1)).toEqual(months(320))
    expect(repeatYear(months(320, { 1: 300 }), 1)).toEqual(months(320))
  })

  it('keeps a change of several months that went back to the usual amount', () => {
    const summer = months(100, { 7: 500, 8: 500 })
    expect(repeatYear(summer, 1)).toEqual(summer)
    const heating = months(40, { 1: 120, 2: 120, 3: 120, 11: 120, 12: 120 })
    expect(repeatYear(heating, 1)).toEqual(heating)
  })

  it('repeats month by month when no amount holds two months running', () => {
    const uneven = ALL_MONTHS.map((month) => month * 10)
    expect(repeatYear(uneven, 1)).toEqual(uneven)
  })

  it('fills the months before the plan of the year starts', () => {
    expect(repeatYear(months(0, { 10: 300, 11: 300, 12: 300 }), 10)).toEqual(months(300))
    expect(repeatYear(months(0, { 11: 300, 12: 350 }), 11)).toEqual(months(350, { 11: 300 }))
    expect(repeatYear(months(0, { 12: 300 }), 12)).toEqual(months(300))
  })
})

describe('previousPlan', () => {
  const lastYear = state().budgetCells
  const withJanuary = (amount: number) =>
    state({
      year: 2027,
      budgetCells: [...lastYear, { categoryId: 'Comida', year: 2027, month: 1, amount }],
    })
  const comida = (from: State, currentMonth: number) =>
    previousPlan(from, currentMonth).writes.find((w) => w.categoryId === 'Comida')?.after

  it('fills the twelve months of an empty year, also one left at 0', () => {
    const empty = previousPlan(state({ year: 2027, budgetCells: lastYear }), 3)
    expect(empty.months).toEqual(ALL_MONTHS)
    expect(empty.writes).toHaveLength(5)
    expect(comida(withJanuary(0), 3)).toEqual(Array(12).fill(300))
  })

  it('counts the months from the first plan of any category, not of each one', () => {
    const planned = (categoryId: string, months: readonly Month[], amount: number) =>
      months.map((month) => ({ categoryId, year: 2026, month, amount }))
    const gifts = planned('Ocio', [12], 300)
    const after = (budgetCells: State['budgetCells']) =>
      previousPlan(state({ year: 2027, budgetCells }), 1).writes.find(
        (w) => w.categoryId === 'Ocio',
      )?.after

    expect(after([...planned('Comida', ALL_MONTHS, 300), ...gifts])).toEqual([
      ...Array(11).fill(0),
      300,
    ])
    expect(after(gifts)).toEqual(Array(12).fill(300))
  })

  it('leaves the planned months, and from the current one on fills only those without any', () => {
    expect(comida(withJanuary(135), 1)).toEqual([135, ...Array(11).fill(300)])
    expect(comida(withJanuary(135), 3)).toEqual([135, 0, ...Array(10).fill(300)])
  })
})

describe('buildBudgetViewModel', () => {
  it('marks the months before today closed, today current and the rest planned', () => {
    const vm = buildBudgetViewModel(state(), NOW)

    expect(vm.currentMonth).toBe(OCTOBER)
    const statuses = vm.types.expense.rows[0].cells.map((cell) => cell.status)
    expect(statuses.slice(0, 9)).toEqual(Array(9).fill('closed'))
    expect(statuses[monthIndex(OCTOBER)]).toBe('current')
    expect(statuses.slice(10)).toEqual(['planned', 'planned'])
  })

  it('treats a past year as closed and a future one as planned', () => {
    expect(buildBudgetViewModel(state({ year: 2025 }), NOW).currentMonth).toBe(13)
    expect(buildBudgetViewModel(state({ year: 2027 }), NOW).currentMonth).toBe(0)
  })

  it('sums what was recorded per month and leaves the months to come without an actual', () => {
    const [comida] = buildBudgetViewModel(state(), NOW).types.expense.rows

    expect(comida.cells[0]).toMatchObject({ planned: 300, actual: 280, diff: -20, tone: 'gain' })
    expect(comida.cells[1]).toMatchObject({ actual: 320.5, diff: 20.5, tone: 'loss' })
    expect(comida.cells[2]).toMatchObject({ actual: 0, diff: -300 })
    expect(comida.cells[monthIndex(OCTOBER)]).toMatchObject({ actual: 40, diff: null, tone: null })
    expect(comida.cells[11]).toMatchObject({ actual: null, diff: null })
  })

  it('reads a shortfall as the bad side for income', () => {
    const [nomina] = buildBudgetViewModel(state(), NOW).types.income.rows

    expect(nomina.cells[0]).toMatchObject({ diff: -100, tone: 'loss' })
  })

  it('totals the year per category and accumulates the deviation over closed months only', () => {
    const [comida, ocio] = buildBudgetViewModel(state(), NOW).types.expense.rows

    expect(comida).toMatchObject({ plannedTotal: 3600, actualTotal: 640.5 })
    // Nine closed months of 300 planned against 600,5 recorded.
    expect(comida.diffToDate).toBe(-2099.5)
    expect(comida.tone).toBe('gain')
    expect(ocio.plannedTotal).toBe(1350)
  })

  it('adds every category into the type totals, month by month', () => {
    const expense = buildBudgetViewModel(state(), NOW).types.expense

    expect(expense.totals.cells[0]).toMatchObject({ planned: 400, actual: 430, diff: 30 })
    expect(expense.totals.plannedTotal).toBe(4950)
    expect(expense.totals.actualTotal).toBe(790.5)
    expect(expense.remaining).toBe(4159.5)
  })

  it('counts as actual only the movements whose accounting month falls in its year', () => {
    const january = (id: string, date: string, amount: number) => ({
      ...tx('expense', 'Comida', 1, amount),
      id,
      date,
    })
    const vm = buildBudgetViewModel(
      state({
        transactions: [
          january('this-year', '2026-01-10', 100),
          january('last-year', '2025-01-10', 1000),
          january('december-counted-here', '2025-12-28', 30),
          january('december-counted-next-year', '2026-12-28', 5000),
        ] as unknown as State['transactions'],
      }),
      NOW,
    )

    expect(vm.types.expense.rows[0].cells[0].actual).toBe(130)
  })

  it('leaves out movements of a category that is not in the list', () => {
    const vm = buildBudgetViewModel(
      state({
        categories: [{ id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 }],
        transactions: [tx('expense', 'Viajes', 1, 90)] as unknown as State['transactions'],
      }),
      NOW,
    )

    expect(vm.types.expense.rows.map((row) => row.category)).toEqual(['Comida'])
    expect(vm.types.expense.totals.cells[0].actual).toBe(0)
  })
})

describe('budget window', () => {
  it('opens on the month before, the current one and the next', () => {
    expect(defaultWindowStart(3, OCTOBER)).toBe(9)
    expect(defaultWindowStart(6, OCTOBER)).toBe(6)
    expect(defaultWindowStart(12, OCTOBER)).toBe(1)
  })

  it('stays inside the year at both ends', () => {
    expect(defaultWindowStart(3, 0)).toBe(1)
    expect(defaultWindowStart(3, 11)).toBe(10)
    expect(defaultWindowStart(3, 12)).toBe(10)
    expect(defaultWindowStart(6, -1)).toBe(1)
  })

  it('moves one month at a time and stops at the edges', () => {
    expect(moveWindow(8, 3, -1)).toBe(7)
    expect(moveWindow(8, 3, 1)).toBe(9)
    expect(moveWindow(1, 3, -1)).toBe(1)
    expect(moveWindow(9, 3, 1)).toBe(10)
  })
})

describe('cellBar', () => {
  it('splits what is within the budget from the excess, against the row scale', () => {
    expect(cellBar({ planned: 100, actual: 150 }, 200)).toEqual({ fill: 50, over: 25, plan: 50 })
    expect(cellBar({ planned: 100, actual: 40 }, 200)).toEqual({ fill: 20, over: 0, plan: 50 })
  })

  it('draws nothing for a month still to come', () => {
    expect(cellBar({ planned: 100, actual: null }, 200)).toEqual({ fill: 0, over: 0, plan: 50 })
  })

  it('survives a row with nothing planned or recorded', () => {
    expect(cellBar({ planned: 0, actual: 0 }, 0)).toEqual({ fill: 0, over: 0, plan: 0 })
  })
})
