import { describe, expect, it } from 'vitest'

import { buildBudgetViewModel } from '../../src/domain/budget/view-model'
import { diagnoseBudget } from '../../src/neon/sections/budget/budget-diagnostic'
import type { Month } from '../../src/lib/month'
import {
  aggregate,
  buildGrid,
  buildMonthList,
  defaultCursor,
  monthlyPlan,
  parseDraft,
  planFigures,
  windowMonths,
  yearSummary,
} from '../../src/neon/sections/budget/year-view-model'
import type { State } from '../../src/scripts/types'

/** 3 October 2026: January to September are closed, October is in progress. */
const NOW = new Date(2026, 9, 3)

function planCells(
  categoryId: string,
  value: number,
  overrides: Record<number, number> = {},
): State['budgetCells'] {
  return Array.from({ length: 12 }, (_, month) => ({
    categoryId,
    year: 2026,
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

function state(): State {
  return {
    year: 2026,
    categories: [
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
      { id: 'Ocio', kind: 'expense', name: 'Ocio', sortOrder: 1 },
    ],
    budgetCells: [
      ...planCells('Nómina', 2000),
      ...planCells('Comida', 300),
      ...planCells('Ocio', 100),
    ],
    transactions: [
      tx('expense', 'Comida', 1, 280),
      tx('expense', 'Comida', 2, 320.5),
      tx('expense', 'Comida', 10, 150),
      tx('expense', 'Ocio', 1, 100),
      tx('income', 'Nómina', 1, 1900),
    ],
  } as unknown as State
}

/** Money formats with no-break spaces; compare with plain ones. */
const plain = (text: string) => text.replace(/\u00a0/g, ' ')

const vm = buildBudgetViewModel(state(), NOW)
const expense = vm.types.expense

it('leaves other years out of the evidence of the budget view', () => {
  const lastYear = state().transactions.map((item) => ({ ...item, date: '2025-02-10', month: 2 }))

  expect(
    diagnoseBudget(vm, lastYear as State['transactions'], { subview: 'year-month', months: [2] })
      .checks,
  ).toEqual(['budget-empty', 'insufficient'])
})

describe('yearSummary', () => {
  it('reads the planned, recorded, remaining and deviation figures of the year', () => {
    const figures = yearSummary('expense', expense, 2026, vm.currentMonth)

    expect(figures[0].value).toContain('4.800,00')
    expect(monthlyPlan(expense)).toBe('unos 400 €')
    expect(figures[1].value).toContain('850,50')
    expect(figures[2].value).toContain('3.949,50')
    // Comida: -20 +20.5; Ocio: 0 on Jan, -100 on the other closed months.
    expect(figures[3].value).toContain('−')
    expect(figures[3].tone).toBeNull()
  })
})

describe('buildGrid', () => {
  const grid = buildGrid('expense', expense, windowMonths('year', defaultCursor(10)), 10)
  const comida = grid.rows[0]

  it('judges closed months, shows the current one and leaves the rest without data', () => {
    expect(comida.cells[0]).toMatchObject({ actual: 280, plan: 300, tone: null, current: false })
    expect(comida.cells[1]).toMatchObject({ actual: 320.5, tone: 'loss' })
    expect(comida.cells[9]).toMatchObject({ actual: 150, current: true })
    expect(comida.cells[10]).toMatchObject({ actual: null, tone: null })
  })

  it('adds a row up over the months that have data, against the plan of those months', () => {
    expect(comida.total).toMatchObject({ actual: 750.5, planDone: 3000, planAll: 3600 })
    expect(grid.total.actual).toBe(850.5)
  })

  it('totals every column and marks the current one', () => {
    const october = grid.monthTotals[9]
    expect(october).toMatchObject({ month: 10, current: true, actual: 150, planAll: 400 })
    expect(grid.monthTotals[10].actual).toBeNull()
  })
})

describe('aggregate', () => {
  it('leaves out of the compared plan the months without data', () => {
    const sum = aggregate(
      'expense',
      [
        { planned: 100, actual: 130 },
        { planned: 100, actual: null },
      ],
      true,
    )
    expect(sum).toMatchObject({ actual: 130, planDone: 100, planAll: 200, tone: 'loss' })
  })
})

describe('buildMonthList', () => {
  const list = buildMonthList('expense', expense, 2, 10)

  it('says what is left or over per category and in total', () => {
    expect(list.lines[0].remaining).toBe('Pasado 21 €')
    expect(list.lines[0].remainingTone).toBe('loss')
    expect(list.lines[1].remaining).toBe('Queda 100 €')
    expect(list.total).toMatchObject({ actual: 320.5, plan: 400, remaining: 'Queda 80 €' })
  })
})

describe('plan panel', () => {
  const row = expense.rows[0]
  const saved = row.cells.map((cell) => String(cell.planned).replace('.', ','))

  it('shows the saved plan, what was recorded and the deviation of the closed months', () => {
    const figures = planFigures('expense', row, saved, 10)
    expect(figures.planned).toContain('3.600,00')
    expect(figures.actual).toContain('750,50')
    expect(figures.deviationLabel).toBe('Desvío hasta sep.')
    // Nine closed months planned at 300, 600,50 recorded.
    expect(plain(figures.deviation)).toBe('−2.099,50 €')
    expect(figures.tone).toBeNull()
  })

  it('follows what is typed and keeps the saved amount of a field that does not parse', () => {
    const typed = [...saved]
    typed[0] = '400'
    typed[1] = 'abc'
    const figures = planFigures('expense', row, typed, 10)
    expect(figures.planned).toContain('3.700,00')
    expect(plain(figures.deviation)).toBe('−2.199,50 €')
    expect(figures.tone).toBeNull()
  })
})

describe('drafts', () => {
  it('parses Spanish and plain decimals and takes a blank as zero', () => {
    expect(parseDraft('64,32')).toBe(64.32)
    expect(parseDraft('1.250')).toBe(1250)
    expect(parseDraft('1.250,5')).toBe(1250.5)
    expect(parseDraft('123.45')).toBe(123.45)
    expect(parseDraft('  ')).toBe(0)
  })
})
