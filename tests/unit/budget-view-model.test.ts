import { describe, expect, it } from 'vitest'

import {
  buildBudgetViewModel,
  cellBar,
  defaultWindowStart,
  moveWindow,
  previousPlan,
} from '../../src/domain/budget/view-model'
import { monthIndex, type Month } from '../../src/lib/month'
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

describe('previousPlan', () => {
  const lastYear = state().budgetCells

  it('repeats December of the year before, whatever the other months had', () => {
    expect(previousPlan(state({ year: 2027, budgetCells: lastYear }))).toEqual([
      { categoryId: 'Nómina', amount: 2000 },
      { categoryId: 'Comida', amount: 300 },
      { categoryId: 'Ocio', amount: 250 },
      { categoryId: 'Hucha', amount: 150 },
      { categoryId: 'Fondos', amount: 200 },
    ])
  })

  it('has nothing to copy once the year has any amount, but a year left at 0 is still empty', () => {
    const january = (amount: number) =>
      state({
        year: 2027,
        budgetCells: [...lastYear, { categoryId: 'Ocio', year: 2027, month: 1, amount }],
      })
    expect(previousPlan(january(30))).toEqual([])
    expect(previousPlan(january(0))).toHaveLength(5)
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
