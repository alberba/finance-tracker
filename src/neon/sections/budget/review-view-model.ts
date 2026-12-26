import type { BudgetRow, BudgetViewModel, PlanWrite } from '../../../domain/budget/view-model'
import { currencySymbol, formatMoney, formatMonthName, formatNumber } from '../../../lib/format'
import { asMonth, atMonth, monthIndex, type Month } from '../../../lib/month'
import { parseMoneyInput, round2 } from '../../../lib/number'

// «Revisar {mes}», the month close review of Presupuesto (artboard
// «Presupuesto · 2560 px», #433): how each expense category did in the month
// that just closed, a suggestion for its budget and the changes to apply from
// the current month through December: in January, December of the year before
// and the whole new year. Pure functions over the budget view-model.

/** The month under review and the months its changes would apply to. */
export interface ReviewPosition {
  /** The year of the closed month. */
  year: number
  closed: Month
  /** The year the changes apply to: in January, the one after the closed month's. */
  applyYear: number
  /** First month the changes apply to; null when there is none left (a past year). */
  applyFrom: Month | null
}

/** The month that just closed; null when the year is still to come. */
export function reviewPosition(view: BudgetViewModel): ReviewPosition | null {
  const { year, currentMonth } = view
  if (currentMonth > 12) return { year, closed: 12, applyYear: year, applyFrom: null }
  if (currentMonth === 1) return { year: year - 1, closed: 12, applyYear: year, applyFrom: 1 }
  const closed = asMonth(currentMonth - 1)
  return closed && { year, closed, applyYear: year, applyFrom: asMonth(currentMonth) }
}

/** «octubre–diciembre», «diciembre» when it is the last month, «enero–diciembre de 2027» in another year. */
export function applyRange({ year, applyYear, applyFrom }: ReviewPosition): string {
  if (!applyFrom) return ''
  const start = formatMonthName(applyFrom).toLowerCase()
  const range = applyFrom === 12 ? start : `${start}–diciembre`
  return applyYear === year ? range : `${range} de ${applyYear}`
}

/** «de octubre a diciembre», «a diciembre»: the same range for running text. */
export function applyRangeProse({ year, applyYear, applyFrom }: ReviewPosition): string {
  if (!applyFrom) return ''
  const range =
    applyFrom === 12 ? 'a diciembre' : `de ${formatMonthName(applyFrom).toLowerCase()} a diciembre`
  return applyYear === year ? range : `${range} de ${applyYear}`
}

export type DecisionMode = 'keep' | 'up' | 'down'

const DECISION_OPTIONS: { mode: DecisionMode; label: string }[] = [
  { mode: 'keep', label: 'Mantener' },
  { mode: 'up', label: 'Subir' },
  { mode: 'down', label: 'Bajar' },
]

/** What can be decided on a category: raising or lowering needs a month to come to change. */
export function decisionOptions({ adjustable }: ReviewCategory) {
  return adjustable ? DECISION_OPTIONS : DECISION_OPTIONS.filter(({ mode }) => mode === 'keep')
}

export const SKIPS_MONTHS_NOTE = 'Los meses con otro importe no cambian.'

/** One user decision: the mode and the amount text being typed. */
export interface Decision {
  mode: DecisionMode
  draft: string
}

export interface Suggestion {
  mode: DecisionMode
  /** The amount suggested for «up» and «down»; the plan for «keep». */
  amount: number
  /** «Sugerencia: 45 € · media 43 €»; only the average for «keep», empty without one. */
  text: string
}

export interface ReviewBar {
  month: Month
  /** Percent of the chart height. */
  height: number
  kind: 'over' | 'closed' | 'normal'
}

export interface ReviewCategory {
  categoryId: string
  category: string
  plan: number
  actual: number
  /** Actual minus plan in the closed month. */
  diff: number
  deviation: string
  overBudget: boolean
  bars: ReviewBar[]
  planLine: number
  /** How many of the months in `bars` went over their budget. */
  overCount: number
  step: number
  suggestion: Suggestion
  /** Whether a month to come has this budget; otherwise there is nothing to raise or lower. */
  adjustable: boolean
  /** Whether a month to come has another amount, which a change leaves as it is. */
  skipsMonths: boolean
  /** The amounts «Subir» and «Bajar» start at. */
  defaultUp: number
  defaultDown: number
}

/** Rounding step of the amounts: 5 for small budgets, 10 for the rest. */
export function amountStep(plan: number): number {
  return plan < 100 ? 5 : 10
}

function ceilToStep(value: number, step: number): number {
  return Math.ceil(round2(value) / step - 1e-9) * step
}

function wholeAmount(value: number, currency: string): string {
  return `${formatNumber(Math.round(value))} ${currencySymbol(currency)}`
}

/**
 * Compares the monthly average with the budget and says what to do; nothing without an average.
 * When the months to come already have another amount (`next`), the budget is not a monthly one, or
 * it is already changed: there is nothing to suggest.
 */
export function suggest(
  plan: number,
  average: number | null,
  currency: string,
  next = plan,
): Suggestion {
  if (average === null) return { mode: 'keep', amount: plan, text: '' }
  if (Math.abs(next - plan) >= 0.005) {
    return { mode: 'keep', amount: plan, text: `Media ${wholeAmount(average, currency)}` }
  }
  const step = amountStep(plan)
  if (average > plan * 1.05) {
    const amount = ceilToStep(average, step)
    return {
      mode: 'up',
      amount,
      text: `Sugerencia: ${wholeAmount(amount, currency)} · media ${wholeAmount(average, currency)}`,
    }
  }
  if (average < plan * 0.8) {
    const amount = Math.max(ceilToStep(average, step), 0)
    return {
      mode: 'down',
      amount,
      text: `Sugerencia: ${wholeAmount(amount, currency)} · media ${wholeAmount(average, currency)}`,
    }
  }
  return { mode: 'keep', amount: plan, text: `Media ${wholeAmount(average, currency)}` }
}

export function deviationText(diff: number, currency: string): string {
  if (diff > 0.005) return `+${formatMoney(diff, currency)} de más`
  if (diff < -0.005) return `${formatMoney(-diff, currency)} de sobra`
  return 'Justo en el presupuesto'
}

/** Accessible description of a category's bars, the closed month last. */
export function barsLabel(category: ReviewCategory, monthName: string, currency: string): string {
  const { overCount, bars } = category
  const over = overCount
    ? `por encima ${overCount} de ${bars.length} meses`
    : 'ningún mes por encima del presupuesto'
  return `${category.category}: ${formatMoney(category.actual, currency)} de ${formatMoney(category.plan, currency)} en ${monthName}; ${over}`
}

/**
 * Expense categories with a budget in the closed month, in the order of the categories list. `rows`
 * are the closed month's year, and `plans` what the months to come have (`plansOf`).
 */
export function reviewCategories(
  rows: BudgetRow[],
  position: ReviewPosition,
  currency: string,
  plans: ReadonlyMap<string, readonly number[]> = plansOf(rows),
): ReviewCategory[] {
  const { closed, applyFrom } = position
  return rows.flatMap((row) => {
    const cell = atMonth(row.cells, closed)
    if (cell.planned <= 0) return []
    const months = row.cells.slice(0, monthIndex(closed) + 1)
    const actuals = months.map((c) => c.actual ?? 0)
    const overCount = months.filter((c) => (c.actual ?? 0) > c.planned + 0.005).length
    const { average } = row
    const plan = cell.planned
    const actual = cell.actual ?? 0
    const diff = round2(actual - plan)
    const step = amountStep(plan)
    const coming = applyFrom
      ? (plans.get(row.categoryId)?.slice(monthIndex(applyFrom)) ?? [])
      : [plan]
    const suggestion = suggest(plan, average, currency, coming[0])
    const max = Math.max(plan, ...actuals, ...months.map((c) => c.planned)) * 1.08
    const pct = (value: number) => Math.round((value / max) * 1000) / 10
    return [
      {
        categoryId: row.categoryId,
        category: row.category,
        plan,
        actual,
        diff,
        deviation: deviationText(diff, currency),
        overBudget: diff > 0.005,
        bars: months.map((c): ReviewBar => {
          const value = c.actual ?? 0
          return {
            month: c.month,
            height: pct(value),
            kind: value > c.planned + 0.005 ? 'over' : c.month === closed ? 'closed' : 'normal',
          }
        }),
        planLine: pct(plan),
        overCount,
        step,
        suggestion,
        adjustable: coming.includes(plan),
        skipsMonths: coming.some((amount) => amount !== plan),
        defaultUp: suggestion.mode === 'up' ? suggestion.amount : plan + step * 2,
        defaultDown: suggestion.mode === 'down' ? suggestion.amount : Math.max(plan - step * 2, 0),
      },
    ]
  })
}

export const AMOUNT_ERROR = 'Escribe un importe de 0 o más.'

/** Raising or lowering to something that is not an amount. */
export function isInvalidAmount(decision: Decision | undefined): boolean {
  return !!decision && decision.mode !== 'keep' && !(parseMoneyInput(decision.draft) >= 0)
}

/** Whether something was decided: an amount that is not one decides nothing. */
export function isDecided(decision: Decision | undefined): decision is Decision {
  return !!decision && !isInvalidAmount(decision)
}

/** The amount a decision settles on; the plan while nothing is decided. */
export function decisionAmount(category: ReviewCategory, decision: Decision | undefined): number {
  if (!isDecided(decision) || decision.mode === 'keep') return category.plan
  return round2(parseMoneyInput(decision.draft))
}

/** The text a new decision starts with in the amount field. */
export function defaultDraft(category: ReviewCategory, mode: DecisionMode): string {
  const amount =
    mode === 'up' ? category.defaultUp : mode === 'down' ? category.defaultDown : category.plan
  return String(round2(amount)).replace('.', ',')
}

export interface ReviewChange {
  categoryId: string
  category: string
  before: number
  after: number
  text: string
}

export function reviewChanges(
  categories: ReviewCategory[],
  decisions: Record<string, Decision | undefined>,
  currency: string,
): ReviewChange[] {
  return categories.flatMap((category) => {
    const after = decisionAmount(category, decisions[category.categoryId])
    if (Math.abs(after - category.plan) < 0.005) return []
    return [
      {
        categoryId: category.categoryId,
        category: category.category,
        before: category.plan,
        after,
        text: `${formatMoney(category.plan, currency)} → ${formatMoney(after, currency)} al mes`,
      },
    ]
  })
}

export interface ReviewTotals {
  reviewed: number
  total: number
  planBefore: number
  planAfter: number
}

export function reviewTotals(
  categories: ReviewCategory[],
  decisions: Record<string, Decision | undefined>,
): ReviewTotals {
  return {
    reviewed: categories.filter((c) => isDecided(decisions[c.categoryId])).length,
    total: categories.length,
    planBefore: round2(categories.reduce((sum, c) => sum + c.plan, 0)),
    planAfter: round2(
      categories.reduce((sum, c) => sum + decisionAmount(c, decisions[c.categoryId]), 0),
    ),
  }
}

export interface ReviewSummary {
  spent: number
  planned: number
  /** «287,93 € por debajo». */
  gap: string
  overBudget: boolean
  /** The categories that went over. */
  over: string[]
}

/** The closed month in one line, computed from the categories under review. */
export function reviewSummary(categories: ReviewCategory[], currency: string): ReviewSummary {
  const spent = round2(categories.reduce((sum, c) => sum + c.actual, 0))
  const planned = round2(categories.reduce((sum, c) => sum + c.plan, 0))
  const diff = round2(spent - planned)
  return {
    spent,
    planned,
    gap:
      Math.abs(diff) < 0.005
        ? 'justo lo previsto'
        : `${formatMoney(Math.abs(diff), currency)} por ${diff < 0 ? 'debajo' : 'encima'}`,
    overBudget: diff > 0.005,
    over: categories.filter((c) => c.overBudget).map((c) => c.category),
  }
}

/**
 * The plans to save, from the ones the months to come have now: a change reaches the months from
 * `from` on that had the closed month's amount. The rest were planned apart (Christmas, a payment).
 */
export function applyPlan(
  plans: ReadonlyMap<string, readonly number[]>,
  changes: ReviewChange[],
  from: Month,
): PlanWrite[] {
  return changes.flatMap(({ categoryId, before: closed, after: amount }) => {
    const before = plans.get(categoryId)
    if (!before) return []
    const after = before.map((value, index) =>
      index + 1 >= from && value === closed ? amount : value,
    )
    return [{ categoryId, before: [...before], after }]
  })
}

/** The twelve months each category has planned. */
export function plansOf(rows: BudgetRow[]): Map<string, number[]> {
  return new Map(rows.map((row) => [row.categoryId, row.cells.map((cell) => cell.planned)]))
}

/** The plan that undoes a write: a month changed since then keeps its current amount. */
export function undoPlan({ before, after }: PlanWrite, current: readonly number[]): number[] {
  return current.map((amount, index) => (amount === after[index] ? before[index] : amount))
}

/** «Septiembre cerró 45,68 € por debajo del presupuesto»: the closed month against its budget. */
export function closeVerdict(
  categories: ReviewCategory[],
  monthName: string,
  currency: string,
): string {
  const diff = round2(categories.reduce((sum, category) => sum + category.diff, 0))
  if (diff > 0.005)
    return `${monthName} cerró ${formatMoney(diff, currency)} por encima del presupuesto`
  if (diff < -0.005)
    return `${monthName} cerró ${formatMoney(-diff, currency)} por debajo del presupuesto`
  return `${monthName} cerró justo en el presupuesto`
}

/** «60 → 40 €»: what a suggestion would do to a budget. */
export function suggestionChange(category: ReviewCategory, currency: string): string {
  return `${plainAmount(category.plan)} → ${plainAmount(category.suggestion.amount)} ${currencySymbol(currency)}`
}

/** How many suggestions the close card spells out before «y N más». */
const LINE_LIMIT = 2

/** «Salud: 60 → 40 €»: what the first suggestions that are a change would do, then how many more. */
export function suggestionLine(categories: ReviewCategory[], currency: string): string {
  const changes = categories.filter((category) => category.suggestion.mode !== 'keep')
  const spelled = changes
    .slice(0, LINE_LIMIT)
    .map((category) => `${category.category}: ${suggestionChange(category, currency)}`)
  const more = changes.length - LINE_LIMIT
  return (more > 0 ? [...spelled, `y ${more} más`] : spelled).join(' · ')
}

function plainAmount(value: number): string {
  return String(round2(value)).replace('.', ',')
}
