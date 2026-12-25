import { describe, expect, it } from 'vitest'

import { buildBudgetViewModel } from '../../src/domain/budget/view-model'
import type { Month } from '../../src/lib/month'
import {
  buildPrepareGroups,
  defaultStart,
  hasAverage,
  plansToSave,
  prepareTarget,
  seedValue,
  split,
  startOptions,
} from '../../src/neon/sections/budget/prepare-view-model'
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

function state(novemberPlanned: boolean, categories: Partial<State> = {}): State {
  const nov: Record<number, number> = novemberPlanned ? {} : { 10: 0 }
  return {
    year: 2026,
    categories: [
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
      { id: 'Hucha', kind: 'saving', name: 'Hucha', sortOrder: 0 },
      { id: 'Fondos', kind: 'investment', name: 'Fondos', sortOrder: 0 },
    ],
    budgetCells: [
      ...planCells('Nómina', 2000, nov),
      ...planCells('Comida', 300, { 9: 310, ...nov }),
      ...planCells('Hucha', 150, nov),
      ...planCells('Fondos', 200, nov),
    ],
    transactions: [
      tx('expense', 'Comida', 1, 200),
      tx('expense', 'Comida', 2, 400),
      tx('expense', 'Comida', 10, 50),
      tx('income', 'Nómina', 1, 1900),
    ],
    ...categories,
  } as unknown as State
}

const view = buildBudgetViewModel(state(false), NOW)
const target = 11
const groups = buildPrepareGroups(view, target)
const comida = groups[1].rows[0]

describe('prepareTarget', () => {
  it('is the month after the one in progress, also in December', () => {
    expect(prepareTarget(view)).toEqual({ year: 2026, month: 11 })
    expect(prepareTarget(buildBudgetViewModel(state(false), new Date(2026, 11, 5)))).toEqual({
      year: 2027,
      month: 1,
    })
    expect(prepareTarget(buildBudgetViewModel(state(false), new Date(2027, 2, 5)))).toBeNull()
    expect(prepareTarget(buildBudgetViewModel(state(false), new Date(2025, 2, 5)))).toBeNull()
  })
})

describe('groups and rows', () => {
  it('averages the actuals of the closed months and keeps the current plan', () => {
    expect(comida.average).toBe(50)
    expect(comida.current).toBe(310)
    expect(comida.stored).toBe(0)
  })
})

describe('start modes', () => {
  it('starts from the current plan, or from what is saved when the month has a plan', () => {
    expect(defaultStart(groups)).toBe('current')
    const saved = buildPrepareGroups(buildBudgetViewModel(state(true), NOW), 11)
    expect(defaultStart(saved)).toBe('saved')
  })

  it('offers «Lo guardado» only with a saved plan', () => {
    expect(startOptions(10, false, true).map((o) => o.label)).toEqual([
      'Media',
      'Octubre',
      'En blanco',
    ])
    expect(startOptions(10, true, true)[0]).toEqual({ mode: 'saved', label: 'Lo guardado' })
  })

  it('knows the plan of the month before, unless that month had none at all', () => {
    expect(comida.previous).toBe(300)
    const cells = state(false).budgetCells.filter((cell) => cell.month !== 9)
    const first = buildBudgetViewModel(state(false, { budgetCells: cells }), NOW)
    expect(buildPrepareGroups(first, 11)[1].rows[0].previous).toBeNull()
    const newCategory = cells.concat(planCells('Hucha', 150))
    const others = buildBudgetViewModel(state(false, { budgetCells: newCategory }), NOW)
    expect(buildPrepareGroups(others, 11)[1].rows[0].previous).toBe(0)
  })

  it('starts from the average when the month in progress has no plan', () => {
    const unplanned = buildBudgetViewModel(state(false, { budgetCells: [] }), NOW)
    expect(defaultStart(buildPrepareGroups(unplanned, 11))).toBe('average')
  })

  it.each([
    { why: 'a steady plan', previous: 300, current: 300, average: 290, start: 300 },
    { why: 'a yearly insurance', previous: 0, current: 600, average: 0, start: 0 },
    { why: 'an extra pay', previous: 2000, current: 4000, average: 2182, start: 2000 },
    { why: 'a raise that stays', previous: 300, current: 320, average: 325, start: 320 },
    {
      why: 'a raise the average lags behind',
      previous: 300,
      current: 320,
      average: 290,
      start: 320,
    },
    { why: 'a first plan', previous: null, current: 300, average: 100, start: 300 },
    { why: 'a cut', previous: 300, current: 250, average: 300, start: 250 },
    { why: 'a new category', previous: 0, current: 300, average: null, start: 300 },
  ])('starts $why at $start', ({ start, ...plans }) => {
    expect(seedValue({ ...comida, ...plans }, 'current')).toBe(start)
  })

  it('starts from the current plan without an average, and does not offer it', () => {
    const january = buildPrepareGroups(buildBudgetViewModel(state(false), new Date(2026, 0, 5)), 11)
    expect(january[1].rows[0].average).toBeNull()
    expect(defaultStart(january)).toBe('current')
    expect(startOptions(1, false, hasAverage(january)).map((o) => o.label)).toEqual([
      'Enero',
      'En blanco',
    ])
  })
})

describe('split', () => {
  const values = {
    'income:Nómina': 2000,
    'expense:Comida': 500,
    'saving:Hucha': 300,
    'investment:Fondos': 200,
  }

  it('totals the groups and the share of the income', () => {
    const figure = split(groups, values)
    expect(figure.income).toBe(2000)
    expect(figure.assigned).toBe(1000)
    expect(figure.free).toBe(1000)
    expect(figure.groups.map((g) => g.share)).toEqual([100, 25, 15, 10])
  })
})

describe('what is saved', () => {
  const values = {
    'income:Nómina': 2000,
    'expense:Comida': 320,
    'saving:Hucha': 0,
    'investment:Fondos': 0,
  }

  const planOf = (repeat: boolean, categoryId: string, target: Month = 11) =>
    plansToSave(view, groups, values, target, repeat).find((p) => p.categoryId === categoryId)?.plan

  it('changes only the target month', () => {
    expect(planOf(false, 'Comida')).toEqual([...Array(9).fill(300), 310, 320, 300])
  })

  it('repeats through December, and leaves the months before', () => {
    expect(planOf(true, 'Hucha', 8)).toEqual([...Array(7).fill(150), 0, 0, 0, 0, 0])
  })
})
