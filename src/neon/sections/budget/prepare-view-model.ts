import type { BudgetRow, BudgetViewModel } from '../../../domain/budget/view-model'
import { formatMoney, formatMonthName } from '../../../lib/format'
import { ALL_MONTHS, asMonth, atMonth, type Month } from '../../../lib/month'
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

/** The month to prepare: the one after the month in progress; null in December, in a past year or in a future one. */
export function prepareTarget(view: BudgetViewModel): Month | null {
  if (view.currentMonth < 1 || view.currentMonth > 11) return null
  return asMonth(view.currentMonth + 1)
}

function monthLower(month: Month): string {
  return formatMonthName(month).toLowerCase()
}

function buildRow(type: BudgetType, row: BudgetRow, current: Month, target: Month): PrepareRow {
  return {
    key: `${type}:${row.categoryId}`,
    type,
    categoryId: row.categoryId,
    category: row.category,
    label: row.label,
    average: row.average,
    current: atMonth(row.cells, current).planned,
    stored: atMonth(row.cells, target).planned,
  }
}

/** Every budget type as a group with its categories as rows; types without categories keep an empty group. */
export function buildPrepareGroups(view: BudgetViewModel, target: Month): PrepareGroup[] {
  const current = asMonth(view.currentMonth) ?? 1
  return (Object.keys(GROUP_DEFS) as BudgetType[]).map((type) => ({
    type,
    id: type,
    ...GROUP_DEFS[type],
    income: MOVEMENT_TYPES[type].flow === 'in',
    rows: view.types[type].rows.map((row) => buildRow(type, row, current, target)),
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

/** The value a row starts at. Without an average it falls back to the current plan. */
export function seedValue(row: PrepareRow, mode: StartMode): number {
  if (mode === 'blank') return 0
  if (mode === 'saved') return row.stored
  if (mode === 'current') return row.current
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
export function rowNote(row: PrepareRow, value: number, currentName: string): string {
  const parts: string[] = []
  if (row.average !== null && !showUseAverage(row, value)) {
    parts.push(`Media ${formatMoney(row.average)}`)
  }
  if (Math.abs(row.current - value) >= 0.005) {
    parts.push(`${currentName.toLowerCase()}: ${formatMoney(row.current)}`)
  }
  const note = parts.join(' · ')
  return `${note.charAt(0).toUpperCase()}${note.slice(1)}`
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

export interface BudgetWrite {
  type: BudgetType
  categoryId: string
  month: Month
  value: number
}

/**
 * The cells to write: for every row, the target month and, with `repeat`, the
 * months after it through December, wherever the stored plan differs from the value.
 */
export function cellsToWrite(
  view: BudgetViewModel,
  groups: readonly PrepareGroup[],
  values: Record<string, number>,
  target: Month,
  repeat: boolean,
): BudgetWrite[] {
  const last = repeat ? 12 : target
  return allRows(groups).flatMap((row) => {
    const value = round2(values[row.key] ?? 0)
    const stored = view.types[row.type].rows.find((r) => r.categoryId === row.categoryId)
    if (!stored) return []
    return ALL_MONTHS.filter((month) => month >= target && month <= last)
      .filter((month) => Math.abs(atMonth(stored.cells, month).planned - value) >= 0.005)
      .map((month) => ({ type: row.type, categoryId: row.categoryId, month, value }))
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
