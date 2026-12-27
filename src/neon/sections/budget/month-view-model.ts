import type { BudgetRow, BudgetViewModel } from '../../../domain/budget/view-model'
import {
  formatDayMonth,
  formatMoney,
  formatMonthName,
  formatMonthOfYear,
  formatMonthYear,
} from '../../../lib/format'
import { ALL_MONTHS, asMonth, atMonth, type Month } from '../../../lib/month'
import { round2 } from '../../../lib/number'
import { dailyCumulative, recordedBy } from '../../../domain/transactions/registry'
import type { Transaction } from '../../../scripts/types'
import { todayISO } from '../../../scripts/utils'

// «Este mes», the cover of Presupuesto (artboard «Presupuesto · 2560 px»,
// #433): what is left of each expense budget this month and at what pace, the
// month's spending day by day against the month before, and one category month
// by month. Pure functions over the shared budget view-model.

/** The month the cover talks about and how far into it we are. */
export interface MonthPosition {
  year: number
  month: Month
  /** Day of the month reached: the last one for a past year, 0 for a future one. */
  day: number
  days: number
}

/** The month in progress of the budget's year, clamped to the year for a past or future one. */
export function monthPosition(view: BudgetViewModel, now: Date): MonthPosition {
  const { year, currentMonth } = view
  const month = asMonth(Math.min(Math.max(currentMonth, 1), 12)) ?? 1
  const days = daysIn(year, month)
  const day = currentMonth > 12 ? days : currentMonth < 1 ? 0 : Math.min(now.getDate(), days)
  return { year, month, day, days }
}

export function daysIn(year: number, month: Month): number {
  return new Date(year, month, 0).getDate()
}

/** «Octubre 2026 · día 10 de 31»; only the month in a future year. */
export function monthKicker({ year, month, day, days }: MonthPosition): string {
  const name = `${formatMonthName(month)} ${year}`
  return day > 0 ? `${name} · día ${day} de ${days}` : name
}

/** What the pace mark stands for: today, or the last day of a closed year («31 dic»). */
export function paceMarkLabel({ year, month, day }: MonthPosition, now: Date): string {
  return year === now.getFullYear()
    ? 'hoy'
    : formatDayMonth(todayISO(new Date(year, month - 1, Math.max(day, 1))))
}

/** «octubre», or «diciembre 2024» when the cover is on another year's. */
export function monthNameOf({ year, month }: MonthPosition, now: Date): string {
  return formatMonthOfYear(month, year, now).toLowerCase()
}

/** The way back to the cover: «Este mes», or «Diciembre 2024» when it is on another year's. */
export function coverName({ year, month }: MonthPosition, now: Date): string {
  return year === now.getFullYear() ? 'Este mes' : formatMonthYear(month, year)
}

/** «este mes», or «en diciembre 2024» when the cover is on another year's. */
export function monthPhrase(position: MonthPosition, now: Date): string {
  return position.year === now.getFullYear() ? 'este mes' : `en ${monthNameOf(position, now)}`
}

export type CategoryStatus = 'over' | 'spent' | 'ahead' | 'slack' | 'on-pace'

export const STATUS_LABEL: Record<CategoryStatus, string> = {
  over: 'Pasado',
  spent: 'Agotado',
  ahead: 'Por encima del ritmo',
  slack: 'Holgado',
  'on-pace': 'A ritmo',
}

/** Statuses that are bad news, painted in --color-loss. */
export function isWarning(status: CategoryStatus): boolean {
  return status === 'over' || status === 'spent' || status === 'ahead'
}

/**
 * How a category is doing: over or out of budget, or its pace against an even
 * spread of the budget over the month (more than 15 % off reads as ahead or slack).
 */
export function categoryStatus(
  plan: number,
  spent: number,
  day: number,
  days: number,
): CategoryStatus {
  const left = plan - spent
  if (left < -0.005) return 'over'
  if (left < 0.005) return 'spent'
  const expected = (plan * day) / days
  const pace = expected > 0 ? spent / expected : 0
  if (pace > 1.15) return 'ahead'
  if (pace < 0.85) return 'slack'
  return 'on-pace'
}

export interface MonthCategory {
  categoryId: string
  category: string
  plan: number
  spent: number
  /** Budget minus spending; negative once over. */
  left: number
  status: CategoryStatus
  /** Spent share of the budget, capped at 100 (percent). */
  fill: number
  /** Where an even pace would be today (percent of the month). */
  tick: number
}

/** Expense categories with a budget this month, in the order of the categories list. */
export function monthCategories(rows: BudgetRow[], position: MonthPosition): MonthCategory[] {
  return rows.flatMap((row) => {
    const cell = atMonth(row.cells, position.month)
    if (cell.planned <= 0) return []
    const spent = cell.actual ?? 0
    return [
      {
        categoryId: row.categoryId,
        category: row.category,
        plan: cell.planned,
        spent,
        left: round2(cell.planned - spent),
        status: categoryStatus(cell.planned, spent, position.day, position.days),
        fill: round1(Math.min(spent / cell.planned, 1) * 100),
        tick: round1((position.day / position.days) * 100),
      },
    ]
  })
}

/** Expense categories that have spending this month but no budget. */
export function unbudgetedCategories(rows: BudgetRow[], position: MonthPosition): string[] {
  return rows
    .filter((row) => {
      const cell = atMonth(row.cells, position.month)
      return cell.planned <= 0 && (cell.actual ?? 0) > 0.005
    })
    .map((row) => row.category)
}

export interface MonthHero {
  /** What is still free across the budgets not yet exhausted. */
  free: number
  planned: number
  daysLeft: number
  /** Free money per remaining day and per week; null once the month is over. */
  perDay: number | null
  perWeek: number | null
}

export function monthHero(categories: MonthCategory[], position: MonthPosition): MonthHero {
  const free = round2(categories.reduce((sum, c) => sum + Math.max(c.left, 0), 0))
  const daysLeft = position.days - position.day
  const perDay = daysLeft > 0 ? round2(free / daysLeft) : null
  return {
    free,
    planned: round2(categories.reduce((sum, c) => sum + c.plan, 0)),
    daysLeft,
    perDay,
    perWeek: perDay === null ? null : round2((free / daysLeft) * 7),
  }
}

/** Widths in em of the display font at its boldest; any other digit takes at most what a 0 does. */
const LETTER_EMS: Partial<Record<string, number>> = { '1': 0.487, '.': 0.205, ',': 0.205 }
const SPACE_EMS = 0.215

/** The widest a money figure may come out, in em, with its cents at `centsScale` of the size. */
export function figureEms(text: string, centsScale = 1): number {
  const comma = text.lastIndexOf(',')
  return [...text].reduce((total, letter, index) => {
    const ems = letter.trim() ? (LETTER_EMS[letter] ?? 0.885) : SPACE_EMS
    const cents = comma >= 0 && index > comma && index <= comma + 2
    return total + ems * (cents ? centsScale : 1)
  }, 0)
}

/** «21 días», «1 día». */
export function daysText(days: number): string {
  return `${days} ${days === 1 ? 'día' : 'días'}`
}

export interface ChartPoint {
  /** 0–300 across the month, 0–100 down the height (SVG viewBox 300×100). */
  x: number
  y: number
}

export interface SpendChart {
  monthName: string
  /** Everything that counts in the month, also what is dated after today, as in Inicio. */
  total: number
  /** What is spent up to today: where the line ends and what is compared. */
  atDay: number
  /** The month before, when there is one in the year and something was recorded by then. */
  previous: { name: string; atDay: number; total: number; points: ChartPoint[] } | null
  points: ChartPoint[]
  /** Spending minus the month before's at the same day; null without a month before. */
  delta: number | null
  /** Today across the month (percent) and each line's height there (percent). */
  todayLeft: number
  todayBottom: number
  previousBottom: number | null
  ticks: { day: number; left: number; today: boolean }[]
}

export function spendChart(
  transactions: readonly Transaction[],
  position: MonthPosition,
): SpendChart {
  const { year, month, day, days } = position
  const current = dailyCumulative(transactions, year, month, day)
  const earlier = month > 1 ? asMonth(month - 1) : null
  const recorded = earlier && recordedBy(transactions, { year, month: earlier })
  const before = recorded ? earlier : null
  const beforeDays = before ? daysIn(year, before) : 0
  const previous = before ? dailyCumulative(transactions, year, before, beforeDays) : []
  const total = dailyCumulative(transactions, year, month, days).at(-1) ?? 0
  const atDay = current.at(-1) ?? 0
  const previousAtDay = previous.length ? (previous[Math.min(day, beforeDays) - 1] ?? 0) : 0
  // One scale for both months, so the longer one still fits.
  const span = Math.max(days, beforeDays) - 1 || 1
  const yMax = Math.max(previous.at(-1) ?? 0, atDay, 1) * 1.08
  const point = (value: number, index: number): ChartPoint => ({
    x: round2((index / span) * 300),
    y: round2(100 - (value / yMax) * 100),
  })
  const pct = (value: number) => round2((value / yMax) * 100)
  const todayLeft = round2((Math.max(day - 1, 0) / span) * 100)
  return {
    monthName: formatMonthName(month).toLowerCase(),
    total,
    atDay,
    previous: before
      ? {
          name: formatMonthName(before).toLowerCase(),
          atDay: previousAtDay,
          total: previous.at(-1) ?? 0,
          points: previous.map(point),
        }
      : null,
    points: current.map(point),
    delta: before && day > 0 ? round2(atDay - previousAtDay) : null,
    todayLeft,
    todayBottom: pct(atDay),
    previousBottom: before && day > 0 ? pct(previousAtDay) : null,
    ticks: [1, 10, 20, 30]
      .filter((tick) => tick <= days)
      .map((tick) => ({ day: tick, left: round2(((tick - 1) / span) * 100), today: tick === day })),
  }
}

/** «120,35 € más que septiembre a día 10». */
export function deltaText(
  delta: number,
  previousName: string,
  day: number,
  currency: string,
): string {
  if (Math.abs(delta) < 0.005) return `Lo mismo que ${previousName} a día ${day}`
  return `${formatMoney(Math.abs(delta), currency)} ${delta > 0 ? 'más' : 'menos'} que ${previousName} a día ${day}`
}

export function chartLabel(chart: SpendChart, day: number, currency: string): string {
  const spent = `${chart.monthName} ${formatMoney(chart.atDay, currency)}`
  const now = day > 0 ? `${spent} a día ${day}` : spent
  if (!chart.previous) return `Gasto acumulado día a día: ${now}`
  return (
    `Gasto acumulado día a día: ${now}, ${chart.previous.name} ` +
    `${formatMoney(chart.previous.atDay, currency)} a la misma fecha y ${formatMoney(chart.previous.total, currency)} en total`
  )
}

export function polyline(points: ChartPoint[]): string {
  return points.map((p) => `${p.x},${p.y}`).join(' ')
}

/** The card's accessible name: «Súper: 185,20 € libres. Ver mes a mes». */
export function categoryAria(category: MonthCategory, currency: string): string {
  const left =
    category.left < 0
      ? `${formatMoney(-category.left, currency)} por encima`
      : `${formatMoney(category.left, currency)} libres`
  return `${category.category}: ${left}. Ver mes a mes`
}

// ---- One category, month by month ---------------------------------------

export interface DetailBar {
  month: Month
  /** Height as a percent of the chart; 0 for a month still to come. */
  height: number
  kind: 'over' | 'current' | 'normal' | 'empty'
}

export interface DetailRow {
  month: Month
  name: string
  sub: string
  value: number
  dev: string
  over: boolean
}

export interface CategoryDetail {
  category: string
  /** The current month's budget, drawn as the dashed line. */
  plan: number
  planLine: number
  average: number | null
  closedCount: number
  overCount: number
  yearToDate: number
  reading: string
  bars: DetailBar[]
  rows: DetailRow[]
}

export function categoryDetail(
  row: BudgetRow,
  position: MonthPosition,
  currency: string,
): CategoryDetail {
  const plan = atMonth(row.cells, position.month).planned
  const closed = row.cells.filter((cell) => cell.status === 'closed')
  const overCount = closed.filter((cell) => (cell.actual ?? 0) > cell.planned + 0.005).length
  const shown = row.cells.filter((cell) => cell.actual !== null)
  const yearToDate = round2(shown.reduce((sum, cell) => sum + (cell.actual ?? 0), 0))
  // Only the current budget is drawn, so only it and the bars set the scale.
  const max = Math.max(plan, ...shown.map((cell) => cell.actual ?? 0), 1) * 1.1
  const pct = (value: number) => round1((value / max) * 100)
  return {
    category: row.category,
    plan,
    planLine: pct(plan),
    average: row.average,
    closedCount: closed.length,
    overCount,
    yearToDate,
    reading: detailReading(overCount, closed.length),
    bars: ALL_MONTHS.map((month) => {
      const cell = atMonth(row.cells, month)
      if (cell.actual === null) return { month, height: 0, kind: 'empty' }
      const kind =
        cell.status === 'current'
          ? 'current'
          : cell.actual > cell.planned + 0.005
            ? 'over'
            : 'normal'
      return { month, height: pct(cell.actual), kind }
    }),
    rows: shown
      .map((cell): DetailRow => {
        const value = cell.actual ?? 0
        const current = cell.status === 'current'
        const diff = round2(value - cell.planned)
        return {
          month: cell.month,
          name: formatMonthName(cell.month),
          sub: current
            ? `en curso · día ${position.day} de ${position.days}`
            : `de ${formatMoney(cell.planned, currency)}`,
          value,
          dev: current
            ? diff > 0.005
              ? `${formatMoney(diff, currency)} por encima`
              : `quedan ${formatMoney(-diff, currency)}`
            : Math.abs(diff) < 0.005
              ? 'justo'
              : diff > 0
                ? `+${formatMoney(diff, currency)} de más`
                : `${formatMoney(-diff, currency)} por debajo`,
          over: !current && diff > 0.005,
        }
      })
      .reverse(),
  }
}

export function detailReading(over: number, closed: number): string {
  if (!closed) return ''
  if (over === 0) return 'No se ha pasado ningún mes.'
  if (over === 1) return 'Se pasó un mes.'
  return `Se pasó ${over} de ${closed} meses; quizá el presupuesto se queda corto.`
}

/** «E», «F»… under the bars. */
export const MONTH_INITIALS = ['E', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const

function round1(value: number): number {
  return Math.round(value * 10) / 10
}
