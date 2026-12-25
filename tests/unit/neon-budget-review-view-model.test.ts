import { describe, expect, it } from 'vitest'

import { buildBudgetViewModel } from '../../src/domain/budget/view-model'
import {
  barsLabel,
  applyPlan,
  applyRange,
  applyRangeProse,
  closeVerdict,
  decisionAmount,
  decisionOptions,
  plansOf,
  reviewCategories,
  reviewChanges,
  reviewPosition,
  reviewSummary,
  reviewTotals,
  suggest,
  suggestionLine,
  undoPlan,
  type Decision,
} from '../../src/neon/sections/budget/review-view-model'
import { formatMoney } from '../../src/lib/format'
import type { Month } from '../../src/lib/month'
import type { State } from '../../src/scripts/types'

/** 3 October 2026: January to September are closed. */
const NOW = new Date(2026, 9, 3)

function planCells(categoryId: string, year: number, value: number): State['budgetCells'] {
  return Array.from({ length: 12 }, (_, index) => ({
    categoryId,
    year,
    month: (index + 1) as Month,
    amount: value,
  }))
}

function tx(category: string, month: number, amount: number) {
  return {
    id: `${category}-${month}`,
    date: `2026-${String(month).padStart(2, '0')}-01`,
    type: 'expense',
    categoryId: category,
    month,
    amount,
  }
}

function build(now = NOW, year = 2026, currency = 'EUR') {
  const state = {
    year,
    currency,
    categories: [
      { id: 'Casa', kind: 'expense', name: 'Casa', sortOrder: 0 },
      { id: 'Súper', kind: 'expense', name: 'Súper', sortOrder: 1 },
      { id: 'Salud', kind: 'expense', name: 'Salud', sortOrder: 2 },
      { id: 'Sin plan', kind: 'expense', name: 'Sin plan', sortOrder: 3 },
    ],
    budgetCells: [
      ...planCells('Casa', year, 650),
      ...planCells('Súper', year, 400),
      ...planCells('Salud', year, 60),
    ],
    transactions: [
      ...Array.from({ length: 9 }, (_, i) => tx('Casa', i + 1, i === 2 ? 708 : 650)),
      ...Array.from({ length: 9 }, (_, i) => tx('Súper', i + 1, i < 5 ? 500 : 450)),
      ...Array.from({ length: 9 }, (_, i) => tx('Salud', i + 1, 18.45)),
    ],
  } as unknown as State
  return buildBudgetViewModel(state, now)
}

describe('reviewPosition', () => {
  it('reviews the month before the current one and applies from the current one', () => {
    expect(reviewPosition(build())).toEqual({
      year: 2026,
      closed: 9,
      applyYear: 2026,
      applyFrom: 10,
    })
  })

  it('in January, reviews December and applies to the whole new year', () => {
    expect(reviewPosition(build(new Date(2026, 0, 10)))).toEqual({
      year: 2025,
      closed: 12,
      applyYear: 2026,
      applyFrom: 1,
    })
  })

  it('has nothing to review in a future year', () => {
    expect(reviewPosition(build(NOW, 2027))).toBeNull()
  })

  it('reviews December of a past year with no month left to apply to', () => {
    expect(reviewPosition(build(new Date(2027, 2, 1)))).toEqual({
      year: 2026,
      closed: 12,
      applyYear: 2026,
      applyFrom: null,
    })
  })

  it('names the apply range', () => {
    const october = reviewPosition(build())!
    const december = reviewPosition(build(new Date(2026, 11, 10)))!
    const january = reviewPosition(build(new Date(2026, 0, 10)))!
    expect(applyRange(october)).toBe('octubre–diciembre')
    expect(applyRange(december)).toBe('diciembre')
    expect(applyRange(january)).toBe('enero–diciembre de 2026')
    expect(applyRangeProse(october)).toBe('de octubre a diciembre')
    expect(applyRangeProse(december)).toBe('a diciembre')
    expect(applyRangeProse(january)).toBe('de enero a diciembre de 2026')
  })
})

describe('reviewCategories', () => {
  const view = build()
  const position = reviewPosition(view)!
  const categories = reviewCategories(view.types.expense.rows, position, 'EUR')

  it('suggests and sums up in the base currency', () => {
    const usd = build(NOW, 2026, 'USD')
    const review = reviewCategories(usd.types.expense.rows, position, usd.currency)

    expect(review[2].suggestion.text).toBe('Sugerencia: 20 US$ · media 18 US$')
    expect(suggestionLine(review, usd.currency)).toContain('Salud: 60 → 20 US$')
    expect(reviewSummary(review, usd.currency).gap).toContain('US$')
  })

  it('keeps the categories with a budget in the closed month', () => {
    expect(categories.map((c) => c.category)).toEqual(['Casa', 'Súper', 'Salud'])
  })

  it('reads the closed month against its budget', () => {
    const casa = categories[0]
    expect(casa).toMatchObject({ plan: 650, actual: 650, diff: 0, overBudget: false })
    expect(casa.deviation).toBe('Justo en el presupuesto')
    expect(casa.bars).toHaveLength(9)
    expect(barsLabel(casa, 'septiembre', 'EUR')).toMatch(/por encima 1 de 9 meses$/)
  })

  it('words an under-spent month as spare money', () => {
    expect(categories[2].deviation).toMatch(/de sobra$/)
  })

  it('suggests raising when the average is above the budget, with a stepped amount', () => {
    const suggestion = categories[1].suggestion
    expect(suggestion.mode).toBe('up')
    expect(suggestion.amount).toBe(480)
    expect(categories[1].defaultUp).toBe(480)
    expect(categories[1].defaultDown).toBe(380)
  })

  it('suggests lowering when the average is far below, with the small step', () => {
    expect(categories[2].suggestion).toMatchObject({ mode: 'down', amount: 20 })
    expect(categories[2].step).toBe(5)
    expect(categories[2].defaultDown).toBe(20)
    expect(categories[2].defaultUp).toBe(70)
  })

  it('offers a change only while a month to come has the budget, and says if one has not', () => {
    const casa = (coming: number[]) => {
      const plans = new Map([['Casa', [...Array(9).fill(650), ...coming]]])
      const [category] = reviewCategories(view.types.expense.rows, position, 'EUR', plans)
      return { options: decisionOptions(category).map((o) => o.mode), skips: category.skipsMonths }
    }
    expect(casa([650, 650, 650])).toEqual({ options: ['keep', 'up', 'down'], skips: false })
    expect(casa([650, 650, 900])).toEqual({ options: ['keep', 'up', 'down'], skips: true })
    expect(casa([0, 0, 0])).toEqual({ options: ['keep'], skips: true })
  })

  it('suggests keeping when the average is within the band', () => {
    expect(categories[0].suggestion.mode).toBe('keep')
  })
})

describe('suggest', () => {
  it('keeps at exactly +5 % and 80 %', () => {
    expect(suggest(100, 105, 'EUR').mode).toBe('keep')
    expect(suggest(100, 80, 'EUR').mode).toBe('keep')
    expect(suggest(100, 105.5, 'EUR').mode).toBe('up')
  })

  it('suggests nothing when the months to come already have another plan', () => {
    expect(suggest(600, 200, 'EUR', 0).mode).toBe('keep')
    expect(suggest(600, 200, 'EUR', 600).mode).toBe('down')
  })

  it('never goes below zero', () => {
    expect(suggest(60, 0, 'EUR')).toMatchObject({ mode: 'down', amount: 0 })
  })
})

describe('decisions', () => {
  const view = build()
  const categories = reviewCategories(view.types.expense.rows, reviewPosition(view)!, 'EUR')
  const supermarket = categories[1]

  it('takes the typed amount, or the default when it is not a number', () => {
    expect(decisionAmount(supermarket, { mode: 'up', draft: '450,5' })).toBe(450.5)
    expect(decisionAmount(supermarket, { mode: 'up', draft: '1.250' })).toBe(1250)
    expect(decisionAmount(supermarket, { mode: 'up', draft: 'abc' })).toBe(480)
    expect(decisionAmount(supermarket, { mode: 'keep', draft: '999' })).toBe(400)
    expect(decisionAmount(supermarket, undefined)).toBe(400)
  })

  it('lists only the categories whose budget changes and totals the plan', () => {
    const decisions: Record<string, Decision> = {
      Casa: { mode: 'keep', draft: '650' },
      Súper: { mode: 'up', draft: '450' },
    }
    const changes = reviewChanges(categories, decisions, 'EUR')
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ categoryId: 'Súper', before: 400, after: 450 })
    expect(reviewTotals(categories, decisions)).toEqual({
      reviewed: 2,
      total: 3,
      planBefore: 1110,
      planAfter: 1160,
    })
  })
})

describe('reviewSummary', () => {
  it('adds up the closed month and names the categories that went over', () => {
    const view = build()
    const categories = reviewCategories(view.types.expense.rows, reviewPosition(view)!, 'EUR')
    // Casa 650, Súper 450 of 400, Salud 18,45 of 60.
    expect(reviewSummary(categories, 'EUR')).toEqual({
      spent: 1118.45,
      planned: 1110,
      gap: `${formatMoney(8.45, 'EUR')} por encima`,
      overBudget: true,
      over: ['Súper'],
    })
  })
})

describe('applyPlan', () => {
  it('writes the new amount from the apply month through December, keeping earlier months', () => {
    const view = build()
    const rows = view.types.expense.rows
    const categories = reviewCategories(rows, reviewPosition(view)!, 'EUR')
    const changes = reviewChanges(categories, { Súper: { mode: 'up', draft: '450' } }, 'EUR')
    const [write] = applyPlan(plansOf(rows), changes, 10)
    expect(write.categoryId).toBe('Súper')
    expect(write.before).toEqual(Array(12).fill(400))
    expect(write.after).toEqual([...Array(9).fill(400), 450, 450, 450])
  })

  it('leaves the months planned with another amount', () => {
    const plan = [...Array(11).fill(20), 300]
    const change = { categoryId: 'Regalos', category: 'Regalos', before: 20, after: 30, text: '' }
    const [write] = applyPlan(new Map([['Regalos', plan]]), [change], 10)
    expect(write.after).toEqual([...Array(9).fill(20), 30, 30, 300])
  })
})

describe('undoPlan', () => {
  const months = (...lastThree: number[]) => [...Array(9).fill(100), ...lastThree]
  const write = {
    categoryId: 'Ocio',
    before: months(100, 100, 100),
    after: months(60, 60, 60),
  }

  it('puts back only the months that still hold the amount the review wrote', () => {
    expect(undoPlan(write, months(60, 60, 400))).toEqual(months(100, 100, 400))
  })
})

describe('the close card', () => {
  const view = build()
  const position = reviewPosition(view)!
  const categories = reviewCategories(view.types.expense.rows, position, 'EUR')

  it('says how the closed month ended against its budget', () => {
    // Súper spent 50 over, Salud 41.55 under: 8.45 over in all.
    expect(closeVerdict(categories, 'Septiembre', 'EUR')).toBe(
      `Septiembre cerró ${formatMoney(8.45, 'EUR')} por encima del presupuesto`,
    )
    expect(closeVerdict(categories.slice(0, 1), 'Septiembre', 'EUR')).toBe(
      'Septiembre cerró justo en el presupuesto',
    )
    expect(closeVerdict([categories[2]], 'Septiembre', 'EUR')).toBe(
      `Septiembre cerró ${formatMoney(41.55, 'EUR')} por debajo del presupuesto`,
    )
  })

  it('lists the budget each suggestion would change, and only those', () => {
    expect(suggestionLine(categories, 'EUR')).toBe('Súper: 400 → 480 € · Salud: 60 → 20 €')
    expect(suggestionLine(categories.slice(0, 1), 'EUR')).toBe('')
  })

  it('spells out two and counts the rest', () => {
    const [, souper, salud] = categories
    expect(suggestionLine([souper, salud, souper, salud], 'EUR')).toBe(
      'Súper: 400 → 480 € · Salud: 60 → 20 € · y 2 más',
    )
  })
})
