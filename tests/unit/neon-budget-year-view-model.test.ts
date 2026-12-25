import { describe, expect, it } from 'vitest'

import { buildBudgetViewModel } from '../../src/domain/budget/view-model'
import { diagnoseBudget } from '../../src/neon/sections/budget/budget-diagnostic'
import type { Month } from '../../src/lib/month'
import {
  aggregate,
  buildGrid,
  buildMonthList,
  defaultCursor,
  deviationSpan,
  deviationTone,
  isChange,
  moveCursor,
  monthlyPlan,
  navigation,
  parseDraft,
  planFigures,
  planReference,
  remainingText,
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

it('reports evidence from the chosen category and accounting window in the annual budget view', () => {
  const data = state()
  const movements = data.transactions.map((item) => ({
    ...item,
    date: item.month === 2 ? '2026-01-31' : `2026-${String(item.month).padStart(2, '0')}-01`,
  }))
  const view = buildBudgetViewModel(data, NOW)

  expect(
    diagnoseBudget(view, movements, {
      subview: 'year-quarter',
      months: [1, 2, 3],
      type: 'expense',
      categoryId: 'Comida',
    }),
  ).toMatchObject({
    fromYear: 2026,
    fromMonth: 1,
    year: 2026,
    month: 3,
    options: ['expense'],
    checks: ['budget-categorized', 'budget-accounting-month'],
  })
  expect(
    diagnoseBudget(view, movements, {
      subview: 'year-month',
      months: [2],
      type: 'expense',
      categoryId: 'Ocio',
    }).checks,
  ).toContain('insufficient')
})

it('leaves other years out of the evidence of the budget view', () => {
  const lastYear = state().transactions.map((item) => ({ ...item, date: '2025-02-10', month: 2 }))

  expect(
    diagnoseBudget(vm, lastYear as State['transactions'], { subview: 'year-month', months: [2] })
      .checks,
  ).toEqual(['budget-empty', 'insufficient'])
})

describe('deviationTone', () => {
  it('paints spending over the plan as a loss and nothing for under it', () => {
    expect(deviationTone('expense', 300, 320, true)).toBe('loss')
    expect(deviationTone('expense', 300, 280, true)).toBeNull()
    expect(deviationTone('investment', 300, 320, true)).toBe('loss')
  })

  it('paints income over the plan as a gain and short of it as a loss only once closed', () => {
    expect(deviationTone('income', 2000, 2100, false)).toBe('gain')
    expect(deviationTone('income', 2000, 1900, true)).toBe('loss')
    expect(deviationTone('income', 2000, 1900, false)).toBeNull()
  })

  it('ignores a difference below a cent', () => {
    expect(deviationTone('expense', 300, 300.004, true)).toBeNull()
  })
})

describe('windows and navigation', () => {
  it('starts the quarter the month before the current one and the month on the current', () => {
    expect(defaultCursor(10)).toEqual({ quarter: 9, month: 10 })
    expect(defaultCursor(1)).toEqual({ quarter: 1, month: 1 })
    expect(defaultCursor(13)).toEqual({ quarter: 10, month: 12 })
    expect(defaultCursor(0)).toEqual({ quarter: 1, month: 1 })
  })

  it('lists the months of each view', () => {
    const cursor = { quarter: 9 as Month, month: 10 as Month }
    expect(windowMonths('year', cursor)).toHaveLength(12)
    expect(windowMonths('quarter', cursor)).toEqual([9, 10, 11])
    expect(windowMonths('month', cursor)).toEqual([10])
  })

  it('slides the quarter and the month inside the year', () => {
    expect(moveCursor('quarter', { quarter: 10, month: 1 }, 1).quarter).toBe(10)
    expect(moveCursor('quarter', { quarter: 1, month: 1 }, -1).quarter).toBe(1)
    expect(moveCursor('quarter', { quarter: 5, month: 1 }, 1).quarter).toBe(6)
    expect(moveCursor('month', { quarter: 1, month: 12 }, 1).month).toBe(12)
    expect(moveCursor('month', { quarter: 1, month: 10 }, -1).month).toBe(9)
    const year = { quarter: 3 as Month, month: 3 as Month }
    expect(moveCursor('year', year, 1)).toBe(year)
  })

  it('disables the arrow at the edge of the year', () => {
    expect(navigation('month', { quarter: 1, month: 1 }, 2026)).toMatchObject({
      canPrev: false,
      canNext: true,
    })
    expect(navigation('quarter', { quarter: 10, month: 1 }, 2026)).toMatchObject({
      canPrev: true,
      canNext: false,
    })
  })
})

describe('yearSummary', () => {
  it('reads the planned, recorded, remaining and deviation figures of the year', () => {
    const figures = yearSummary('expense', expense, 2026, vm.currentMonth, 'EUR')

    expect(figures[0].value).toContain('4.800,00')
    expect(monthlyPlan(expense, 'EUR')).toBe('unos 400 €')
    expect(figures[1].value).toContain('850,50')
    expect(figures[2].value).toContain('3.949,50')
    // Comida: -20 +20.5; Ocio: 0 on Jan, -100 on the other closed months.
    expect(figures[3].value).toContain('−')
    expect(figures[3].tone).toBeNull()
  })

  it('says there is no deviation before a month closes', () => {
    const january = buildBudgetViewModel(state(), new Date(2026, 0, 5))
    const figures = yearSummary('expense', january.types.expense, 2026, january.currentMonth, 'EUR')
    expect(figures[3]).toMatchObject({ label: 'Desvío', value: '—', tone: null })
  })

  it('names the span of a past year and of a month in progress', () => {
    expect(deviationSpan(10)).toBe('hasta sep.')
    expect(deviationSpan(13)).toBe('en el año')
    expect(deviationSpan(1)).toBe('')
    expect(deviationSpan(0)).toBe('')
  })

  it('colours the income deviation when it falls short', () => {
    const figures = yearSummary('income', vm.types.income, 2026, vm.currentMonth, 'EUR')
    expect(figures[3].tone).toBe('loss')
    expect(figures[2].label).toBe('Falta por ingresar')
  })
})

describe('buildGrid', () => {
  const grid = buildGrid('expense', expense, windowMonths('year', defaultCursor(10)), 10, 'EUR')
  const comida = grid.rows[0]

  it('judges closed months, shows the current one and leaves the rest without data', () => {
    expect(comida.cells[0]).toMatchObject({ actual: 280, plan: 300, tone: null, current: false })
    expect(comida.cells[1]).toMatchObject({ actual: 320.5, tone: 'loss' })
    expect(comida.cells[9]).toMatchObject({ actual: 150, current: true })
    expect(comida.cells[10]).toMatchObject({ actual: null, tone: null })
  })

  it('gives each cell a title and the accessible name of its plan button', () => {
    expect(plain(comida.cells[1].title)).toBe(
      'Febrero: 320,50 € de 300,00 € presupuestados · +20,50 €',
    )
    expect(plain(comida.cells[10].title)).toBe(
      'Noviembre: sin movimientos, 300,00 € presupuestados',
    )
    expect(comida.cells[1].editLabel).toBe('Presupuesto de Comida en febrero')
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

  it('says how far each month of a quarter is', () => {
    const quarter = buildGrid('expense', expense, [9, 10, 11], 10, 'EUR')
    expect(quarter.statuses).toEqual({ 9: 'cerrado', 10: 'en curso', 11: 'previsto' })
    expect(quarter.rows[0].cells).toHaveLength(3)
  })
})

describe('aggregate', () => {
  it('has no recorded amount when no cell has data', () => {
    const none = aggregate('expense', [{ planned: 100, actual: null }], true)
    expect(none).toEqual({ actual: null, planDone: 0, planAll: 100, tone: null })
  })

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
  const list = buildMonthList('expense', expense, 2, 10, 'EUR')

  it('orders the categories by how much of the budget they used', () => {
    expect(list.lines.map((line) => line.category)).toEqual(['Comida', 'Ocio'])
    const october = buildMonthList('expense', expense, 10, 10, 'EUR')
    expect(october.lines.map((line) => line.category)).toEqual(['Comida', 'Ocio'])
    const november = buildMonthList('expense', expense, 11, 10, 'EUR')
    expect(november.lines.every((line) => line.ratio === -1)).toBe(true)
  })

  it('says what is left or over per category and in total', () => {
    expect(list.lines[0].remaining).toBe('Pasado 21 €')
    expect(list.lines[0].remainingTone).toBe('loss')
    expect(list.lines[1].remaining).toBe('Queda 100 €')
    expect(list.total).toMatchObject({ actual: 320.5, plan: 400, remaining: 'Queda 80 €' })
  })

  it('words the remainder by the type', () => {
    expect(remainingText('income', 300, 'EUR')).toBe('Falta 300 €')
    expect(remainingText('income', -50, 'EUR')).toBe('Sobra 50 €')
    expect(remainingText('expense', -50, 'EUR')).toBe('Pasado 50 €')
    expect(remainingText('expense', 0.001, 'EUR')).toBe('Sin diferencia')
  })
})

describe('plan panel', () => {
  const row = expense.rows[0]
  const saved = row.cells.map((cell) => String(cell.planned).replace('.', ','))

  it('shows the saved plan, what was recorded and the deviation of the closed months', () => {
    const figures = planFigures('expense', row, saved, 10, 'EUR')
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
    const figures = planFigures('expense', row, typed, 10, 'EUR')
    expect(figures.planned).toContain('3.700,00')
    expect(plain(figures.deviation)).toBe('−2.199,50 €')
    expect(figures.tone).toBeNull()
  })

  it('has no deviation before a month closes', () => {
    const figures = planFigures('expense', row, saved, 1, 'EUR')
    expect(figures).toMatchObject({ deviationLabel: 'Desvío', deviation: '—', tone: null })
  })

  it('references each month by what was recorded', () => {
    expect(plain(planReference(row.cells[0], 'EUR'))).toBe('real 280,00 €')
    expect(plain(planReference(row.cells[9], 'EUR'))).toBe('en curso · real 150,00 €')
    expect(planReference(row.cells[10], 'EUR')).toBe('sin movimientos')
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

  it('refuses what is not a non-negative number', () => {
    expect(parseDraft('abc')).toBeNull()
    expect(parseDraft('-5')).toBeNull()
  })

  it('tells a change from the saved amount by a cent', () => {
    expect(isChange(300, 300.004)).toBe(false)
    expect(isChange(300, 310)).toBe(true)
  })
})
