import { baseCurrencyOf } from '../investment/exchange-rates'
import {
  ALL_MONTHS,
  asMonth,
  atMonth,
  monthFromDate,
  monthIndex,
  type Month,
} from '../../lib/month'
import { plannedAmount } from '../../lib/budget-cells'
import { categoryById } from '../../lib/categories'
import { everyMovementType, MOVEMENT_TYPES } from '../transactions/movement-types'
import type { Tone } from '../../lib/tone'
import { decorateCategoryLabel } from '../../scripts/category-emoji'
import { MONTHS, type BudgetType, type State } from '../../scripts/types'
import { round2 } from '../../scripts/utils'
import { getCategoriesForType } from '../transactions/categories'
import { accountingYear } from '../transactions/registry'

/** How many months the table shows at once. */
export type BudgetRange = 3 | 6 | 12

/** A closed month is judged; the current one is under way; a planned one has not started. */
export type BudgetMonthStatus = 'closed' | 'current' | 'planned'

export interface BudgetCell {
  month: Month
  status: BudgetMonthStatus
  planned: number
  /** What was recorded; null for a month still to come. */
  actual: number | null
  /** Actual minus planned, only once the month is closed. */
  diff: number | null
  /** Whether the deviation is good or bad news; null when there is none to judge. */
  tone: Tone | null
}

export interface BudgetLine {
  cells: BudgetCell[]
  plannedTotal: number
  actualTotal: number
  /** Deviation accumulated over the closed months. */
  diffToDate: number
  tone: Tone | null
}

export interface BudgetRow extends BudgetLine {
  categoryId: string
  category: string
  label: string
  /** See `monthlyAverage`. */
  average: number | null
}

export interface BudgetTypeViewModel {
  type: BudgetType
  rows: BudgetRow[]
  totals: BudgetLine
  /** What is left to spend, earn or invest until December. */
  remaining: number
}

export interface BudgetViewModel {
  /** The base currency of every plan and amount. */
  currency: string
  year: number
  /** The month in progress (1-12): 13 for a past year, 0 for a future one. */
  currentMonth: number
  types: Record<BudgetType, BudgetTypeViewModel>
}

export const BUDGET_TYPES: readonly BudgetType[] = everyMovementType([
  'expense',
  'income',
  'saving',
  'investment',
])

function currentMonthOf(year: number, now: Date): number {
  if (year < now.getFullYear()) return MONTHS.length + 1
  if (year > now.getFullYear()) return 0
  return monthFromDate(now)
}

export function statusOf(month: Month, current: number): BudgetMonthStatus {
  if (month < current) return 'closed'
  return month === current ? 'current' : 'planned'
}

/** Passing a ceiling budget is bad news; for a floor one (income), falling short is. */
export function toneOf(type: BudgetType, diff: number): Tone | null {
  if (Math.abs(diff) < 0.005) return null
  const over = diff > 0
  return over === (MOVEMENT_TYPES[type].budget === 'floor') ? 'gain' : 'loss'
}

/** What a category recorded, by month counted from January of the year: 1 is January, 0 the December before. */
interface CategoryHistory {
  /** The month of its first movement. An opening does not count: it declares titles held before. */
  first: number
  amounts: Map<number, number>
}

function categoryHistories(state: State, type: BudgetType): Map<string, CategoryHistory> {
  const histories = new Map<string, CategoryHistory>()
  for (const transaction of state.transactions) {
    const month = asMonth(Number(transaction.month))
    const year = accountingYear(transaction)
    if (transaction.type !== type || !month || year === null) continue
    const at = (year - state.year) * MONTHS.length + month
    const categoryId = transaction.categoryId ?? ''
    const history = histories.get(categoryId) ?? { first: Infinity, amounts: new Map() }
    if (transaction.side !== 'opening') history.first = Math.min(history.first, at)
    history.amounts.set(at, (history.amounts.get(at) ?? 0) + Number(transaction.amount || 0))
    histories.set(categoryId, history)
  }
  return histories
}

function buildLine(
  type: BudgetType,
  current: number,
  planned: number[],
  actual: number[],
): BudgetLine {
  const cells = ALL_MONTHS.map((month): BudgetCell => {
    const status = statusOf(month, current)
    const diff =
      status === 'closed' ? round2(atMonth(actual, month) - atMonth(planned, month)) : null
    return {
      month,
      status,
      planned: round2(atMonth(planned, month)),
      actual: status === 'planned' ? null : round2(atMonth(actual, month)),
      diff,
      tone: diff === null ? null : toneOf(type, diff),
    }
  })
  const diffToDate = round2(cells.reduce((total, cell) => total + (cell.diff ?? 0), 0))
  return {
    cells,
    plannedTotal: round2(planned.reduce((total, value) => total + value, 0)),
    actualTotal: round2(cells.reduce((total, cell) => total + (cell.actual ?? 0), 0)),
    diffToDate,
    tone: toneOf(type, diffToDate),
  }
}

/** Complete months below which an average says nothing. */
const MIN_HISTORY = 3

/**
 * What a category adds up to in a complete month, on average: the year's closed months, reaching
 * back into the year before while they are fewer than three. The month of its first movement may
 * be a partial one, so it counts from the next on; from there, a month without any counts as 0.
 */
function monthlyAverage({ first, amounts }: CategoryHistory, currentMonth: number): number | null {
  if (currentMonth < 1) return null
  const from = Math.max(first + 1, Math.min(1, currentMonth - MIN_HISTORY))
  const count = currentMonth - from
  if (count < MIN_HISTORY) return null
  let total = 0
  for (let at = from; at < currentMonth; at++) total += amounts.get(at) ?? 0
  return round2(total / count)
}

const NO_HISTORY: CategoryHistory = { first: Infinity, amounts: new Map() }

function buildType(state: State, type: BudgetType, current: number): BudgetTypeViewModel {
  const histories = categoryHistories(state, type)
  const rows = getCategoriesForType(state, type).map((category): BudgetRow => {
    // The year's plan is a derived reading of the cells (#609).
    const planned = ALL_MONTHS.map((month) =>
      plannedAmount(state.budgetCells, category.id, state.year, month),
    )
    const history = histories.get(category.id) ?? NO_HISTORY
    const actual = ALL_MONTHS.map((month) => history.amounts.get(month) ?? 0)
    return {
      categoryId: category.id,
      category: category.name,
      label: decorateCategoryLabel(type, category.name, category.emoji),
      average: monthlyAverage(history, current),
      ...buildLine(type, current, planned, actual),
    }
  })
  const sum = (pick: (cell: BudgetCell) => number) =>
    ALL_MONTHS.map((month) =>
      rows.reduce((total, row) => total + pick(atMonth(row.cells, month)), 0),
    )
  const totals = buildLine(
    type,
    current,
    sum((cell) => cell.planned),
    sum((cell) => cell.actual ?? 0),
  )
  return {
    type,
    rows,
    totals,
    remaining: round2(Math.max(0, totals.plannedTotal - totals.actualTotal)),
  }
}

export function buildBudgetViewModel(state: State, now = new Date()): BudgetViewModel {
  const currentMonth = currentMonthOf(Number(state.year), now)
  return {
    currency: baseCurrencyOf(state),
    year: Number(state.year),
    currentMonth,
    types: {
      expense: buildType(state, 'expense', currentMonth),
      income: buildType(state, 'income', currentMonth),
      saving: buildType(state, 'saving', currentMonth),
      investment: buildType(state, 'investment', currentMonth),
    },
  }
}

/**
 * A category's twelve months, repeated for the year after. Its usual level is the last amount held
 * two months running, and a month unlike its neighbours (an insurance, Christmas) keeps its own in
 * the same month. So does every month after the level first appears: what came between was temporary.
 * The first month has only one neighbour: below the level it is the amount before a raise. Without a
 * level, each month repeats its own. The months before `first`, when the year's
 * plan starts, say nothing: they take the level, or else December's.
 */
export function repeatYear(plan: readonly number[], first: Month): number[] {
  const start = monthIndex(first)
  const level = plan.findLast((amount, index) => index > start && plan[index - 1] === amount)
  const held = level === undefined ? -1 : plan.indexOf(level, start)
  return plan.map((amount, index) => {
    if (index < start) return level ?? plan[plan.length - 1]
    if (level === undefined) return amount
    const alone =
      (index === start ? amount > level : plan[index - 1] !== amount) && plan[index + 1] !== amount
    return alone || index > held ? amount : level
  })
}

/** A category's twelve months before and after a write. */
export interface PlanWrite {
  categoryId: string
  before: number[]
  after: number[]
}

export interface PlanCopy {
  /** The months it fills: those of the year without any plan. */
  months: Month[]
  writes: PlanWrite[]
}

/**
 * What «Copiar el plan» writes on a year: the plan of the year before (`repeatYear`) in the months
 * without any, from the one in progress on, or in the twelve while the year is empty.
 */
export function previousPlan(
  state: Pick<State, 'year' | 'categories' | 'budgetCells'>,
  currentMonth: number,
): PlanCopy {
  const plannedMonths = (year: number) =>
    state.budgetCells
      .filter(
        (cell) =>
          cell.year === year && cell.amount > 0 && categoryById(state.categories, cell.categoryId),
      )
      .map((cell) => cell.month)
  const planned = new Set(plannedMonths(state.year))
  const first = ALL_MONTHS.find((month) => plannedMonths(state.year - 1).includes(month)) ?? 1
  const months = ALL_MONTHS.filter(
    (month) => !planned.size || (month >= currentMonth && !planned.has(month)),
  )
  const planOf = (categoryId: string, year: number) =>
    ALL_MONTHS.map((month) => plannedAmount(state.budgetCells, categoryId, year, month))
  const writes = state.categories.flatMap(({ id: categoryId }) => {
    const repeated = repeatYear(planOf(categoryId, state.year - 1), first)
    if (!months.some((month) => atMonth(repeated, month) > 0)) return []
    const before = planOf(categoryId, state.year)
    const after = before.map((amount, index) =>
      months.includes((index + 1) as Month) ? repeated[index] : amount,
    )
    return [{ categoryId, before, after }]
  })
  return { months, writes }
}

/** First month of a window: the month before the current one, the current one and what follows. */
export function defaultWindowStart(range: BudgetRange, currentMonth: number): Month {
  return clampStart(currentMonth + 2 - range, range)
}

/** Slides the window one month back (-1) or forward (1), inside the year. */
export function moveWindow(start: Month, range: BudgetRange, direction: -1 | 1): Month {
  return clampStart(start + direction, range)
}

function clampStart(start: number, range: BudgetRange): Month {
  return Math.max(1, Math.min(MONTHS.length + 1 - range, start)) as Month
}

/**
 * A compliance bar as percentages of the row scale (the largest amount in the
 * visible window): what is within the budget, the excess and where the budget sits.
 */
export function cellBar(
  cell: Pick<BudgetCell, 'planned' | 'actual'>,
  scale: number,
): { fill: number; over: number; plan: number } {
  if (scale <= 0) return { fill: 0, over: 0, plan: 0 }
  const pct = (value: number) => Math.round((value / scale) * 1000) / 10
  const actual = cell.actual ?? 0
  return {
    fill: pct(Math.min(actual, cell.planned)),
    over: pct(Math.max(0, actual - cell.planned)),
    plan: pct(cell.planned),
  }
}
