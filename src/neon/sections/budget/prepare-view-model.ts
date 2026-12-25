import type { BudgetRow, BudgetViewModel } from '../../../domain/budget/view-model'
import { formatMoney, formatMonthName } from '../../../lib/format'
import { asMonth, atMonth, type Month } from '../../../lib/month'
import { round2 } from '../../../lib/number'
import { MOVEMENT_TYPES } from '../../../domain/transactions/movement-types'
import type { BudgetType } from '../../../scripts/types'

// «Hacer el presupuesto» of Presupuesto (artboard «Presupuesto ·
// 2560 px», #433): the plan of next month, category by category, against what
// comes in. Pure functions over the shared budget view-model; the screen only
// holds the values being edited.

/** Where the values start from. `saved` only exists when the month already has a plan. */
export type StartMode = 'saved' | 'average' | 'current' | 'blank'

export interface PrepareRow {
  /** Unique across groups: `type:categoryId`. */
  key: string
  type: BudgetType
  categoryId: string
  category: string
  label: string
  /** The row's monthly average; null with too little history. */
  average: number | null
  /** The plan of the month in progress. */
  current: number
  /** The plan of the month before it; null when that month had none in any category. */
  previous: number | null
  /** The plan already stored for the target month. */
  stored: number
}

export interface PrepareGroup {
  type: BudgetType
  /** Heading id suffix. */
  id: string
  label: string
  /** Tailwind background class of the group's swatch and share of the bar. */
  swatch: string
  income: boolean
  /** Whether its categories pay the subscriptions. */
  subscriptions: boolean
  rows: PrepareRow[]
}

/** Every budget type's group, in the order the sheet shows them. */
const GROUP_DEFS: Record<BudgetType, Pick<PrepareGroup, 'label' | 'swatch' | 'subscriptions'>> = {
  income: { label: 'Lo que entra', swatch: 'bg-soft', subscriptions: false },
  expense: { label: 'Gastos', swatch: 'bg-peach', subscriptions: true },
  saving: { label: 'Ahorro', swatch: 'bg-lilac3', subscriptions: false },
  investment: { label: 'Inversión', swatch: 'bg-lilac', subscriptions: false },
}

export interface PrepareTarget {
  year: number
  month: Month
}

/** The month to prepare: the one after the month in progress; null in a past year or in a future one. */
export function prepareTarget({ year, currentMonth }: BudgetViewModel): PrepareTarget | null {
  if (currentMonth === 12) return { year: year + 1, month: 1 }
  const month = currentMonth < 1 ? null : asMonth(currentMonth + 1)
  return month && { year, month }
}

function monthLower(month: Month): string {
  return formatMonthName(month).toLowerCase()
}

function hasPlan(view: BudgetViewModel, month: Month): boolean {
  return Object.values(view.types).some(({ totals }) => atMonth(totals.cells, month).planned > 0)
}

function buildRow(
  type: BudgetType,
  row: BudgetRow,
  current: Month,
  target: Month,
  targetView: BudgetViewModel,
  previousView: BudgetViewModel,
): PrepareRow {
  const planned = (view: BudgetViewModel, month: Month) => {
    const found = view.types[type].rows.find((r) => r.categoryId === row.categoryId)
    return found ? atMonth(found.cells, month).planned : 0
  }
  const before = asMonth(current - 1) ?? 12
  return {
    key: `${type}:${row.categoryId}`,
    type,
    categoryId: row.categoryId,
    category: row.category,
    label: row.label,
    average: row.average,
    current: atMonth(row.cells, current).planned,
    previous: hasPlan(previousView, before) ? planned(previousView, before) : null,
    stored: planned(targetView, target),
  }
}

/**
 * Every budget type as a group with its categories as rows; types without categories keep an empty
 * group. `view` brings the history, and `targetView` the plan of the target month: in December, next
 * year's. `previousView` brings the plan of the month before the one in progress: in January, last year's.
 */
export function buildPrepareGroups(
  view: BudgetViewModel,
  target: Month,
  targetView = view,
  previousView = view,
): PrepareGroup[] {
  const current = asMonth(view.currentMonth) ?? 1
  return (Object.keys(GROUP_DEFS) as BudgetType[]).map((type) => ({
    type,
    id: type,
    ...GROUP_DEFS[type],
    income: MOVEMENT_TYPES[type].flow === 'in',
    rows: view.types[type].rows.map((row) =>
      buildRow(type, row, current, target, targetView, previousView),
    ),
  }))
}

export function allRows(groups: readonly PrepareGroup[]): PrepareRow[] {
  return groups.flatMap((group) => group.rows)
}

/** Whether the target month already has a plan to start from. */
export function hasSavedPlan(groups: readonly PrepareGroup[]): boolean {
  return allRows(groups).some((row) => row.stored > 0)
}

/** The plan of the month in progress, if it has one: an average also carries what was a one-off. */
export function defaultStart(groups: readonly PrepareGroup[]): StartMode {
  if (hasSavedPlan(groups)) return 'saved'
  const planned = allRows(groups).some((row) => row.current > 0)
  return !planned && hasAverage(groups) ? 'average' : 'current'
}

/** Whether there is enough history to start from the average. */
export function hasAverage(groups: readonly PrepareGroup[]): boolean {
  return allRows(groups).some((row) => row.average !== null)
}

/** Options of «Empezar desde», labelled with the month in progress. */
export function startOptions(
  current: Month,
  saved: boolean,
  average: boolean,
): { mode: StartMode; label: string }[] {
  const options: { mode: StartMode; label: string }[] = [
    ...(average ? [{ mode: 'average' as const, label: 'Media' }] : []),
    { mode: 'current', label: formatMonthName(current) },
    { mode: 'blank', label: 'En blanco' },
  ]
  return saved ? [{ mode: 'saved', label: 'Lo guardado' }, ...options] : options
}

/** A raise above this share of the plan before may be for one month only. */
const LARGE_RAISE = 0.5

/**
 * The plan of the month in progress, unless it soared only for that month: then, the one before.
 * The average tells a one-off (an insurance, an extra pay) from a raise that stays.
 */
function usualPlan({ current, previous, average }: PrepareRow): number {
  const oneOff =
    average !== null &&
    previous !== null &&
    current > previous * (1 + LARGE_RAISE) &&
    Math.abs(average - previous) < Math.abs(average - current)
  return oneOff ? previous : current
}

/** The value a row starts at. Without an average it falls back to the current plan. */
export function seedValue(row: PrepareRow, mode: StartMode): number {
  if (mode === 'blank') return 0
  if (mode === 'saved') return row.stored
  if (mode === 'current') return usualPlan(row)
  return row.average ?? row.current
}

/** The types whose ± moves in large steps: income and investment. */
const LARGE_STEP: Record<BudgetType, boolean> = {
  income: true,
  expense: false,
  saving: false,
  investment: true,
}

/** The amount a ± press moves: income and investment move in large steps, the rest by size. */
export function stepFor(type: BudgetType, value: number): number {
  if (LARGE_STEP[type]) return 50
  return value < 100 ? 5 : 10
}

export function stepValue(type: BudgetType, value: number, direction: 1 | -1): number {
  return Math.max(0, round2(value + direction * stepFor(type, value)))
}

/**
 * «Media 1.060,00 € · octubre: 1.100,00 €»: the average once the value is already
 * there (until then «Usar media» says it), and the current month when it differs.
 */
export function rowNote(
  row: PrepareRow,
  value: number,
  currentName: string,
  currency: string,
): string {
  const parts: string[] = []
  if (row.average !== null && !showUseAverage(row, value)) {
    parts.push(`Media ${formatMoney(row.average, currency)}`)
  }
  const name = parts.length ? currentName.toLowerCase() : currentName
  const current = currentNote(row, value, name, currency)
  if (current) parts.push(current)
  return parts.join(' · ')
}

/** «Octubre: 1.100,00 €»: the plan of the month in progress, only when the value differs. */
export function currentNote(
  row: PrepareRow,
  value: number,
  currentName: string,
  currency: string,
): string {
  if (Math.abs(row.current - value) < 0.005) return ''
  return `${currentName}: ${formatMoney(row.current, currency)}`
}

/** «Usar media» is offered while the value differs from the average. */
export function showUseAverage(row: PrepareRow, value: number): boolean {
  return row.average !== null && Math.abs(value - row.average) > 0.5
}

export interface GroupFigure {
  type: BudgetType
  total: number
  /** Share of the month's income, null without income. */
  share: number | null
}

export interface Split {
  income: number
  assigned: number
  /** Income minus what is assigned; negative when more is split than comes in. */
  free: number
  groups: GroupFigure[]
}

export function split(groups: readonly PrepareGroup[], values: Record<string, number>): Split {
  const totals = groups.map((group) => ({
    group,
    total: round2(group.rows.reduce((sum, row) => sum + (values[row.key] ?? 0), 0)),
  }))
  const income = round2(totals.filter((t) => t.group.income).reduce((sum, t) => sum + t.total, 0))
  const assigned = round2(
    totals.filter((t) => !t.group.income).reduce((sum, t) => sum + t.total, 0),
  )
  return {
    income,
    assigned,
    free: round2(income - assigned),
    groups: totals.map(({ group, total }) => ({
      type: group.type,
      total,
      share: income > 0 ? Math.round((total / income) * 100) : null,
    })),
  }
}

/** «42 %», or a dash without income. */
export function shareText(share: number | null): string {
  return share === null ? '—' : `${share} %`
}

/** Whether more is split than comes in, and how to name what is left. */
export function freeFigures(free: number): { label: string; over: boolean } {
  const over = free < -0.005
  return { label: over ? 'Te pasas' : 'Sin destino', over }
}

/** Accessible description of the stacked bar. */
export function barLabel(groups: readonly PrepareGroup[], figure: Split): string {
  const parts = figure.groups
    .filter((g) => !groups.find((x) => x.type === g.type)?.income)
    .map((g) => `${groups.find((x) => x.type === g.type)?.label} ${shareText(g.share)}`)
  const free =
    figure.income > 0 ? Math.round((Math.max(figure.free, 0) / figure.income) * 100) : null
  return `Reparto: ${parts.join(', ')}, sin destino ${shareText(free)}`
}

/**
 * The year's plans to save: for every row, its value in the target month and, with `repeat`, in the
 * months after it through December.
 */
export function plansToSave(
  targetView: BudgetViewModel,
  groups: readonly PrepareGroup[],
  values: Record<string, number>,
  target: Month,
  repeat: boolean,
): { categoryId: string; plan: number[] }[] {
  const last = repeat ? 12 : target
  return allRows(groups).flatMap((row) => {
    const value = round2(values[row.key] ?? 0)
    const stored = targetView.types[row.type].rows.find((r) => r.categoryId === row.categoryId)
    if (!stored) return []
    const plan = stored.cells.map(({ month, planned }) =>
      month >= target && month <= last ? value : planned,
    )
    return [{ categoryId: row.categoryId, plan }]
  })
}

/** «Repetir este reparto en diciembre» / «…hasta diciembre»; null in December. */
export function repeatLabel(target: Month): string | null {
  if (target >= 12) return null
  return target === 11
    ? 'Repetir este reparto en diciembre'
    : 'Repetir este reparto hasta diciembre'
}

/** «Guardado para noviembre», «…noviembre y diciembre», «…de noviembre a diciembre». */
export function savedSummary(target: Month, repeat: boolean): string {
  const first = monthLower(target)
  if (!repeat || target >= 12) return `Guardado para ${first}`
  if (target === 11) return `Guardado para ${first} y diciembre`
  return `Guardado de ${first} a diciembre`
}
