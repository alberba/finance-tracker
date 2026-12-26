import { asMonth, monthIndex, YEAR_START, type Month } from '../../lib/month'
import { wealthTotals } from '../../lib/finance-core'
import { toSnapshotDate } from '../../scripts/contribution-workflow'
import {
  formatAsOf,
  formatAxisMoney,
  formatDayMonth,
  formatMoney as formatMoneyIn,
  formatMonthName,
  formatPercent,
  formatSignedMoney as formatSignedMoneyIn,
} from '../../lib/format'
import { plannedAmount } from '../../lib/budget-cells'
import { categoriesOfKind, categoryNameOf } from '../../lib/categories'
import type {
  Category,
  PendingMovement,
  State,
  Transaction,
  TransactionType,
} from '../../scripts/types'
import {
  accountingYear,
  dailyCumulative,
  inPeriod,
  monthTotals,
  recordedBy,
  signedAmount,
} from '../../domain/transactions/registry'
import { isSpending, isTransfer } from '../../domain/transactions/movement-types'
import { latestFirst } from '../../domain/transactions/order'
import { buildGoalsViewModel, buildSavingGoals } from '../../domain/goals/view-model'
import { goalPlans, monthLabel } from '../sections/goals/view-model'
import {
  accountLedgers,
  monthEnd,
  totalInvestedCapital,
  type AccountLedgers,
} from '../../domain/investment/account-ledger'
import { accountValuesAt } from '../../domain/investment/calculations'
import type { InvestmentToday } from '../../domain/investment/investment-today'
import { buildInvestmentDashboardViewModel } from '../../domain/investment/view-model'
import { buildLineChart, type LabelledLineChart } from '../ui/line-chart'

/**
 * The home (DESIGN.md, «Inicio en escritorio»): what is left
 * this month, what waits for a yes, net worth, investments, the latest
 * movements, spending by category and goals. Always one month, with no picker:
 * the current one while the configured year is this year, December for a past
 * year and January for a coming one (the year lives in Configuración).
 */

/** The stretch the charts of the home draw, picked in the header. */

export type ChartPreset = '1m' | '3m' | '6m' | '1a'
export type ChartRange = ChartPreset | `from-${number}-${number}`
/** Gain, loss or neither: the text color of a figure. */
export type FigureTone = 'gain' | 'loss' | 'neutral'

export interface MonthBar {
  month: string
  value: string
  /** Share of the highest of the six months, 0–100. */
  height: number
  current: boolean
}

export interface MonthRow {
  kind: 'income' | 'expense' | 'investment'
  label: string
  amount: string
  /** Under a label that already says the direction: only what went the other way keeps its sign. */
  underLabel: string
  bars: MonthBar[]
  /** The six months read aloud, for the bars are decoration to a screen reader. */
  history: string
}

export interface SpendingPace {
  lead: string
  emphasis: string
  tail: string
  tone: FigureTone
}

export type DashboardChart = LabelledLineChart

/** Expenses added up day by day: the month so far and the whole month before it, if anything was recorded by then. */
export interface PaceChart {
  /** Days of the shown month: the x axis runs from day 1 to this one. */
  days: number
  current: { name: string; values: number[]; texts: string[] }
  previous: { name: string; values: number[]; texts: string[] } | null
}

export interface NeonDashboardViewModel {
  /** «ene – nov 2026»: the stretch the charts draw, beside the range picker. */
  rangeSpan: string
  /** The presets with the months each would draw. */
  rangeOptions: Array<{ value: ChartRange; label: string; span: string }>
  /** What the picker says for the range in use: «último año», «desde mayo». */
  rangeLabel: string
  selectedRange: ChartRange
  /** When the resting figures are from: «hoy», «a 31 dic 2024» in a past year, «según lo apuntado» in a coming one. */
  asOf: string
  rangeBounds: { firstYear: number; endYear: number; endMonth: Month }
  month: {
    /** «Marzo», or «Diciembre 2024» in another year. */
    name: string
    /** «este mes», or «en diciembre 2024» in another year. */
    phrase: string
    status: string
    /** «Te quedan», or «Te quedaron» once the month is closed. */
    leftLabel: string
    left: { text: string; tone: FigureTone }
    income: string
    /** What waits for a yes in this month alone; null when nothing does. */
    pendingNote: string | null
    split: {
      segments: Array<{ key: 'expense' | 'investment' | 'unspent'; weight: number }>
      label: string
    } | null
    rows: MonthRow[]
    pace: SpendingPace | null
    /** Spending of the month day by day against the month before, for the mobile chart. */
    paceChart: PaceChart | null
  }
  pending: {
    count: number
    /** The month's amount when every pending is of the shown month, their number otherwise. */
    note: string
    items: Array<{ id: string; description: string; amount: string; due: string; tone: FigureTone }>
    moreLabel: string | null
  }
  wealth: {
    value: string
    monthChange: { text: string; tone: FigureTone; label: string } | null
    /** Change since the start of the chart range, as a share; null on «1m» (it is this month's). */
    periodChange: { text: string; tone: FigureTone; label: string } | null
    /** Per chart point, the same two changes as of that month, for while it is read. */
    steps: Array<{
      month: { text: string; tone: FigureTone; label: string } | null
      period: { text: string; tone: FigureTone; label: string } | null
    }>
    chart: DashboardChart
  }
  investments: {
    value: string
    /** Value against what was put in: the gain or loss the card answers with. */
    gain: { text: string; tone: FigureTone } | null
    /** What was put in («17.167,93 €»), the gain's baseline; null with nothing invested. */
    invested: string | null
    positions: Array<{ name: string; weight: number; share: string }>
    chart: DashboardChart
    /**
     * Per chart point, the value against what had been put in by then (the mobile
     * chart draws it over a zero line); null when a range picked by hand starts in
     * an earlier year, which draws the value alone.
     */
    gains: { values: number[]; texts: string[]; invested: string[] } | null
    empty: boolean
  }
  recent: {
    items: Array<{
      id: string
      type: TransactionType
      description: string
      category: string
      /** «21 nov», for the row's accessible name. */
      date: string
      /** The day of the month («21»), shown once per day in the date column. */
      day: string
      /** Under the day: «hoy», the weekday («sáb») or, dated outside the month, the month («oct»). */
      dayLabel: string
      /** The first movement of its day: the date column and the rule above it. */
      newDay: boolean
      amount: string
    }>
    empty: string
  }
  categories: Array<{
    category: string
    spent: string
    limit: string | null
    /** Share of the limit spent, 0–100; 0 without a limit. */
    width: number
    over: boolean
  }>
  goals: Array<{ key: string; name: string; progress: string; width: number; detail: string }>
}

export const CHART_RANGES: ReadonlyArray<{ value: ChartPreset; label: string }> = [
  { value: '1m', label: 'Último mes' },
  { value: '3m', label: 'Últimos 3 meses' },
  { value: '6m', label: 'Últimos 6 meses' },
  { value: '1a', label: 'Último año' },
]

const SHORT_MONTHS = [
  'ene',
  'feb',
  'mar',
  'abr',
  'may',
  'jun',
  'jul',
  'ago',
  'sep',
  'oct',
  'nov',
  'dic',
] as const
// Monthly points, one more than the months of the range so it spans them,
// into the year before when they reach that far.
const PERIOD_LABEL: Record<ChartPreset, string> = {
  '1m': 'este mes',
  '3m': 'en 3 meses',
  '6m': 'en 6 meses',
  '1a': 'en 12 meses',
}
const RANGE_POINTS: Record<ChartPreset, number> = { '1m': 2, '3m': 4, '6m': 7, '1a': 13 }

function customStart(range: ChartRange): Period | null {
  if (!range.startsWith('from-')) return null
  const [, year, rawMonth] = range.split('-')
  const month = asMonth(Number(rawMonth))
  return month ? { year: Number(year), month } : null
}

export function parseDashboardRange(
  input: string,
  { firstYear, endYear, endMonth }: NeonDashboardViewModel['rangeBounds'],
): ChartRange | null {
  const match = /^(?:(0?[1-9]|1[0-2])\s*\/\s*)?([1-9][0-9]{3})$/.exec(input.trim())
  if (!match) return null
  const year = Number(match[2])
  const month = Number(match[1] ?? 1)
  if (year < firstYear || year > endYear || (year === endYear && month > endMonth)) return null
  return `from-${year}-${month}`
}

function rangePoints(period: Period, range: ChartRange): number {
  const start = customStart(range)
  if (!start) return RANGE_POINTS[range as ChartPreset]
  return (period.year - start.year) * 12 + period.month - start.month + 1
}

function monthNameAt(period: Period, includeYear: boolean): string {
  const month = formatMonthName(period.month)
  return includeYear ? `${month} ${period.year}` : month
}

/** «este mes», or «en diciembre 2024» when the shown year is another. */
function monthPhrase(period: ReturnType<typeof shownPeriod>): string {
  return period.phase === 'open'
    ? 'este mes'
    : `en ${monthNameAt(period, true).toLocaleLowerCase('es')}`
}

function sinceLabel(start: Period, period: Period): string {
  return `desde ${monthNameAt(start, start.year !== period.year).toLocaleLowerCase('es')}`
}

const HISTORY_MONTHS = 6
// Ceilings for the lists of the home: the widgets show as many rows as their
// box fits (NeonFitList), so these only stop a very tall widget from running out.
const PENDING_SHOWN = 12
const RECENT_LIMIT = 12
const CATEGORY_LIMIT = 10
const POSITION_LIMIT = 4
const ROW_LABEL = { income: 'Ingresos', expense: 'Gastos', investment: 'Inversión' } as const
/** Below this change (in %), the pace reads as the same. */
const SAME_PACE = 0.05

type Period = { year: number; month: Month }

const round2 = (value: number) => Math.round(value * 100) / 100

function previous({ year, month }: Period): Period {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: (month - 1) as Month }
}

/** The month the dashboard is about, and how far into it today is. */
function shownPeriod(
  year: number,
  today: string,
): Period & { phase: 'open' | 'closed' | 'coming' } {
  const todayYear = Number(today.slice(0, 4))
  if (year < todayYear) return { year, month: 12, phase: 'closed' }
  if (year > todayYear) return { year, month: 1, phase: 'coming' }
  return { year, month: Number(today.slice(5, 7)) as Month, phase: 'open' }
}

export function buildNeonDashboardViewModel({
  state,
  pending,
  range,
  today,
  investmentToday,
}: {
  state: State
  /** The open pending movements, in the order to show them. */
  pending: readonly PendingMovement[]
  range: ChartRange
  today: string
  /** The investment at market, for the month in progress (`buildInvestmentToday`). */
  investmentToday?: InvestmentToday
}): NeonDashboardViewModel {
  const currency = state.currency || 'EUR'
  const money = (value: number) => formatMoneyIn(value, currency)
  const signed = (value: number) => formatSignedMoneyIn(value, currency)
  const period = shownPeriod(state.year, today)
  const totals = monthTotals(state.transactions, period.year, period.month)
  const left = totals.net
  const pendingCount = pending.length
  const monthPending = pending.filter(({ occurrenceDate, accountingMonth }) =>
    inPeriod(
      {
        date: occurrenceDate,
        month: accountingMonth ?? (Number(occurrenceDate.slice(5, 7)) as Month),
      },
      period,
    ),
  )
  const monthPendingTotal = round2(monthPending.reduce((sum, item) => sum + signedAmount(item), 0))
  const pendingNote = monthPending.length ? `${signed(monthPendingTotal)} por confirmar` : null

  const firstRecord = firstRecordedMonth(state, period)
  const rangeBounds = {
    firstYear: periodAt(firstRecord).year,
    endYear: period.year,
    endMonth: period.month,
  }
  const start = customStart(range)
  if (start && !parseDashboardRange(`${start.month}/${start.year}`, rangeBounds)) range = '1a'
  const ledgers = accountLedgers(state)
  const valuesAt = accountValuesAt(ledgers, investmentToday)
  const readMonth = (at: number): ChartMonth => {
    const target = periodAt(at)
    const { net, investment } = wealthTotals(state.accounts, valuesAt(target.year, target.month))
    return { ...target, net, investment, invested: totalInvestedCapital(ledgers, at) }
  }
  const presetMonths = chartMonths(period, null, firstRecord, readMonth)
  const months = customStart(range)
    ? chartMonths(period, customStart(range), firstRecord, readMonth)
    : presetMonths

  return {
    rangeSpan: rangeSpan(period, range, months),
    rangeOptions: CHART_RANGES.map((option) => ({
      ...option,
      span: rangeSpan(period, option.value, presetMonths),
    })),
    rangeLabel: rangeLabel(period, range),
    selectedRange: range,
    asOf: formatAsOf(toSnapshotDate(period.year, period.month), today),
    rangeBounds,
    month: {
      name: monthNameAt(period, period.phase !== 'open'),
      phrase: monthPhrase(period),
      status: monthStatus(period),
      leftLabel: period.phase === 'closed' ? 'Te quedaron' : 'Te quedan',
      left: { text: money(left), tone: left < 0 ? 'loss' : 'neutral' },
      income: money(totals.income),
      pendingNote,
      split: incomeSplit(totals),
      rows: monthRows(state.transactions, period, money, signed),
      pace: spendingPace(state.transactions, period, today),
      paceChart: paceChart(state.transactions, period, today, money),
    },
    pending: {
      count: pendingCount,
      note:
        pendingNote && monthPending.length === pendingCount
          ? pendingNote
          : `${pendingCount} por confirmar`,
      items: pending.slice(0, PENDING_SHOWN).map((item) => {
        const amount = signedAmount(item)
        return {
          id: item.id,
          description: item.description,
          amount: isTransfer(item.type) ? money(Math.abs(item.amount)) : signed(amount),
          due: `vence el ${formatDayMonth(item.occurrenceDate)}`,
          tone: amount > 0 ? 'gain' : 'neutral',
        }
      }),
      moreLabel: pendingCount > PENDING_SHOWN ? `Ver los ${pendingCount} pendientes` : null,
    },
    wealth: wealthBlock(state, period, range, months, money, signed),
    investments: investmentsBlock(
      state,
      period,
      range,
      months,
      money,
      signed,
      investmentToday,
      ledgers,
    ),
    recent: recentBlock(state.transactions, state.categories, period, money, signed, today),
    categories: categoriesBlock(state, period, money),
    goals: goalsBlock(state, period, money, today, investmentToday, ledgers),
  }
}

function rangeLabel(period: Period, range: ChartRange): string {
  const start = customStart(range)
  if (start) return sinceLabel(start, period)
  const option = CHART_RANGES.find(({ value }) => value === range)
  return (option?.label ?? '').toLocaleLowerCase('es')
}

/** «sep – nov 2026», or both years when the range crosses January. */
function rangeSpan(period: Period, range: ChartRange, months: readonly ChartMonth[]): string {
  const start =
    customStart(range) ??
    months[drawnFrom(months, range, period, (month) => month.net !== 0)] ??
    period
  const from = SHORT_MONTHS[monthIndex(start.month)]
  const to = SHORT_MONTHS[monthIndex(period.month)]
  if (start.year !== period.year) return `${from} ${start.year} – ${to} ${period.year}`
  return from === to ? `${to} ${period.year}` : `${from} – ${to} ${period.year}`
}

/** What the charts read of a month: at its close, or today for the one in progress. */
type ChartMonth = Period & { net: number; investment: number; invested: number }

/** The month of a `monthEnd`. */
function periodAt(at: number): Period {
  const year = Math.floor((at - 1) / 12)
  return { year, month: (at - year * 12) as Month }
}

/** The month end of the first movement or close; January of the shown year when there is none before. */
function firstRecordedMonth(state: State, period: Period): number {
  let first = monthEnd(period.year, 1)
  for (const tx of state.transactions) {
    const year = accountingYear(tx)
    if (year !== null) first = Math.min(first, monthEnd(year, tx.month))
  }
  for (const { year, month } of state.wealthSnapshots ?? [])
    first = Math.min(first, monthEnd(year, month))
  return first
}

/**
 * The months the charts can draw, up to the shown one: its year, and before it
 * from the month picked by hand or as far as «1a» reaches (and one more, for
 * the first change). A preset never goes back past the first record: until
 * then an account only repeats its opening balance.
 */
function chartMonths(
  period: Period,
  start: Period | null,
  firstRecord: number,
  readMonth: (at: number) => ChartMonth,
): ChartMonth[] {
  const last = monthEnd(period.year, period.month)
  const first = start
    ? monthEnd(start.year, start.month)
    : Math.max(firstRecord, last - RANGE_POINTS['1a'])
  const from = Math.min(first, monthEnd(period.year, 1))
  return Array.from({ length: last - from + 1 }, (_, index) => readMonth(from + index))
}

/**
 * Which point a range starts at. A preset skips the empty ones it would open
 * with: a line, or a change, that comes from zero says nothing.
 */
function drawnFrom<T>(
  points: readonly T[],
  range: ChartRange,
  period: Period,
  hasData: (point: T) => boolean,
): number {
  const start = Math.max(0, points.length - rangePoints(period, range))
  if (customStart(range)) return start
  const first = points.findIndex(hasData)
  return first === -1 ? points.length : Math.max(start, first)
}

/** «ene», or with its year «ene 2027»; «ene 27» in a preset, which writes more of them. */
function axisMonth(period: Period, range: ChartRange, includeYear: boolean): string {
  const month = SHORT_MONTHS[monthIndex(period.month)]
  if (!includeYear) return month
  return `${month} ${customStart(range) ? period.year : String(period.year).slice(2)}`
}

function monthStatus(period: ReturnType<typeof shownPeriod>): string {
  if (period.phase === 'closed') return 'Mes cerrado'
  if (period.phase === 'coming') return 'Mes por empezar'
  // The month in progress needs no label: the title already names it.
  return ''
}

function incomeSplit(
  totals: ReturnType<typeof monthTotals>,
): NeonDashboardViewModel['month']['split'] {
  if (totals.income <= 0) return null
  const spent = totals.expense + totals.investment
  // When spending passes the income, the bar shows how the spending split.
  const base = Math.max(totals.income, spent)
  const weight = (value: number) => round2((Math.max(value, 0) / base) * 100)
  const segments = [
    { key: 'expense' as const, label: 'gastos', weight: weight(totals.expense) },
    { key: 'investment' as const, label: 'inversión', weight: weight(totals.investment) },
    { key: 'unspent' as const, label: 'sin gastar', weight: weight(totals.income - spent) },
  ]
  return {
    segments: segments.map(({ key, weight }) => ({ key, weight })),
    label: `Reparto de los ingresos: ${segments
      .map(({ label, weight }) => `${label} ${formatPercent(weight, { digits: 1 })}`)
      .join(', ')}`,
  }
}

function monthRows(
  transactions: Transaction[],
  period: Period,
  money: (value: number) => string,
  signed: (value: number) => string,
): MonthRow[] {
  const periods: Period[] = [period]
  while (periods.length < HISTORY_MONTHS) periods.unshift(previous(periods[0]))
  const history = periods.map((target) => monthTotals(transactions, target.year, target.month))

  return (['income', 'expense', 'investment'] as const).map((kind) => {
    const values = history.map((totals) => totals[kind])
    const highest = Math.max(...values, 0)
    const format = (value: number) => signed(signedAmount({ type: kind, amount: value }))
    const now = values[values.length - 1]
    return {
      kind,
      label: ROW_LABEL[kind],
      amount: format(now),
      underLabel: now < 0 ? format(now) : money(now),
      bars: values.map((value, index) => ({
        month: SHORT_MONTHS[monthIndex(periods[index].month)],
        value: format(value),
        // A month that sold more than it bought put nothing in: no bar.
        height: highest > 0 ? round2((Math.max(value, 0) / highest) * 100) : 0,
        current: index === values.length - 1,
      })),
      history: `Últimos seis meses: ${values
        .map((value, index) => `${SHORT_MONTHS[monthIndex(periods[index].month)]} ${format(value)}`)
        .join(', ')}.`,
    }
  })
}

/** Expenses of the month against the previous one, both up to the same day of the month. */
function spendingPace(
  transactions: Transaction[],
  period: ReturnType<typeof shownPeriod>,
  today: string,
): SpendingPace | null {
  if (period.phase === 'coming') return null
  const before = previous(period)
  const days = daysIn(before)
  const spent = dailyCumulative(transactions, period.year, period.month, reachedDay(period, today))
  const earlier = dailyCumulative(transactions, before.year, before.month, days)
  const base = earlier[Math.min(spent.length, days) - 1]
  if (base <= 0) return null
  const change = ((spent[spent.length - 1] - base) / base) * 100
  const open = period.phase === 'open'
  const against = formatMonthName(before.month).toLowerCase()
  if (Math.abs(change) < SAME_PACE) {
    return {
      lead: open ? 'Llevas ' : 'Gastaste ',
      emphasis: 'lo mismo',
      tail: open ? ` que a estas alturas de ${against}.` : ` que en ${against}.`,
      tone: 'neutral',
    }
  }
  return {
    lead: open ? 'Llevas un ' : 'Gastaste un ',
    emphasis: `${formatPercent(Math.abs(change), { digits: 1 })} ${change < 0 ? 'menos' : 'más'}`,
    tail: open ? ` de gasto que a estas alturas de ${against}.` : ` que en ${against}.`,
    tone: change < 0 ? 'gain' : 'loss',
  }
}

function daysIn({ year, month }: Period): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** The last day of the month there is spending to show for: today's while it is open. */
function reachedDay(period: ReturnType<typeof shownPeriod>, today: string): number {
  return period.phase === 'open' ? Number(today.slice(8, 10)) : daysIn(period)
}

function paceChart(
  transactions: Transaction[],
  period: ReturnType<typeof shownPeriod>,
  today: string,
  money: (value: number) => string,
): PaceChart | null {
  if (period.phase === 'coming') return null
  const days = daysIn(period)
  const before = previous(period)
  const current = dailyCumulative(
    transactions,
    period.year,
    period.month,
    reachedDay(period, today),
  )
  const earlier = dailyCumulative(transactions, before.year, before.month, daysIn(before))
  if (!current.at(-1) && !earlier.at(-1)) return null
  const series = (target: Period, values: number[]) => ({
    name: formatMonthName(target.month).toLowerCase(),
    values,
    texts: values.map(money),
  })
  const recorded = recordedBy(transactions, before)
  return {
    days,
    current: series(period, current),
    previous: recorded ? series(before, earlier) : null,
  }
}

function chart(
  values: number[],
  labels: string[],
  names: string[],
  money: (value: number) => string,
  currency: string,
  name: string,
): DashboardChart {
  const geometry = buildLineChart(values)
  return {
    ...geometry,
    labels,
    tickLabels: formatAxisMoney(
      geometry.ticks.map((tick) => tick.value),
      currency,
    ),
    readings: values.map((value, index) => ({ name: names[index] ?? '', value: money(value) })),
    label: values.length
      ? `Evolución ${name} de ${names[0]?.toLocaleLowerCase('es')} a ${names[values.length - 1]?.toLocaleLowerCase('es')}: de ${money(values[0])} a ${money(values[values.length - 1])}`
      : `Evolución ${name}: sin datos`,
  }
}

/** «+28,0 %»: the change as a share of where it started; the amount if it started at 0. */
function shareChange(
  current: number,
  from: number,
  signed: (value: number) => string,
): { text: string; tone: FigureTone } {
  const amount = round2(current - from)
  const tone = toneOf(amount)
  if (from === 0) return { text: signed(amount), tone }
  return {
    text: formatPercent((amount / Math.abs(from)) * 100, { digits: 1, signed: true }),
    tone,
  }
}

function change(
  current: number,
  from: number,
  signed: (value: number) => string,
): { text: string; tone: FigureTone } {
  const amount = round2(current - from)
  const share =
    from !== 0
      ? ` (${formatPercent((amount / Math.abs(from)) * 100, { digits: 1, signed: true })})`
      : ''
  return { text: `${signed(amount)}${share}`, tone: toneOf(amount) }
}

/** Green up, red down, and neither when nothing moved. */
function toneOf(amount: number): FigureTone {
  return amount < 0 ? 'loss' : amount > 0 ? 'gain' : 'neutral'
}

function wealthBlock(
  state: State,
  period: ReturnType<typeof shownPeriod>,
  range: ChartRange,
  months: ChartMonth[],
  money: (value: number) => string,
  signed: (value: number) => string,
): NeonDashboardViewModel['wealth'] {
  const nets = months.map(({ net }) => net)
  const current = nets[nets.length - 1] ?? 0
  const start = drawnFrom(months, range, period, (month) => month.net !== 0)
  const drawn = months.slice(start)
  const includeYear = drawn.some(({ year }) => year !== period.year)
  // A preset with fewer months than it asks for says where it starts instead.
  const whole = !customStart(range) && drawn.length === rangePoints(period, range)
  const periodLabel = whole
    ? PERIOD_LABEL[range as ChartPreset]
    : sinceLabel(drawn[0] ?? period, period)

  /** «este mes» for the one in progress; any other, by its name. */
  const changeLabel = (at: number) =>
    at === nets.length - 1 && period.phase === 'open'
      ? 'este mes'
      : `en ${monthNameAt(months[at], includeYear).toLocaleLowerCase('es')}`

  // Today's point keeps the words the card shows at rest («este mes», «en 12 meses»).
  const steps = nets.slice(start).map((net, index) => {
    const at = start + index
    const today = at === nets.length - 1
    return {
      month: at > 0 ? { ...change(net, nets[at - 1], signed), label: changeLabel(at) } : null,
      period:
        index > 0 && !(today && nets.length - start <= 2)
          ? {
              ...shareChange(net, nets[start], signed),
              label: today ? periodLabel : sinceLabel(drawn[0], period),
            }
          : null,
    }
  })
  const evolution = chart(
    nets.slice(start),
    drawn.map((point) => axisMonth(point, range, includeYear)),
    drawn.map((point) => monthNameAt(point, includeYear)),
    money,
    state.currency || 'EUR',
    'del patrimonio',
  )
  // What a screen reader hears at each point: its amount, then the same two changes.
  const readings = evolution.readings.map((reading, index) => {
    const step = steps[index]
    const note = [step?.month, step?.period]
      .filter((change) => change !== null && change !== undefined)
      .map((change) => `${change.text} ${change.label}`)
      .join(', ')
    return note ? { ...reading, note } : reading
  })

  return {
    value: money(current),
    monthChange:
      nets.length > 1
        ? {
            ...change(current, nets[nets.length - 2], signed),
            label: changeLabel(nets.length - 1),
          }
        : null,
    periodChange:
      nets.length - start > 2
        ? { ...shareChange(current, nets[start], signed), label: periodLabel }
        : null,
    steps,
    chart: { ...evolution, readings },
  }
}

function investmentsBlock(
  state: State,
  period: Period,
  range: ChartRange,
  months: ChartMonth[],
  money: (value: number) => string,
  signed: (value: number) => string,
  investmentToday: InvestmentToday | undefined,
  ledgers: AccountLedgers,
): NeonDashboardViewModel['investments'] {
  const portfolio = buildInvestmentDashboardViewModel(
    state,
    period.month,
    'simple',
    investmentToday,
    ledgers,
  )
  const ranked = portfolio.accounts.filter((position) => position.weight > 0)
  const shown = ranked.slice(0, POSITION_LIMIT).map((position) => ({
    name: position.name,
    weight: round2(position.weight),
  }))
  const rest = ranked.slice(POSITION_LIMIT).reduce((sum, position) => sum + position.weight, 0)
  if (rest > 0) shown.push({ name: 'Otros', weight: round2(rest) })
  const points = months.map((month) => ({ ...month, opening: false }))
  // With nothing before it, the shown year also has the value it opened with.
  if (points[0]?.year === period.year) {
    const valueOf = accountValuesAt(ledgers, investmentToday)(period.year, YEAR_START)
    points.unshift({
      ...points[0],
      investment: wealthTotals(state.accounts, valueOf).investment,
      invested: totalInvestedCapital(ledgers, monthEnd(period.year, YEAR_START)),
      opening: true,
    })
  }
  const drawn = points.slice(
    drawnFrom(points, range, period, (point) => point.investment !== 0 || point.invested !== 0),
  )
  const includeYear = drawn.some(({ year }) => year !== period.year)

  return {
    value: money(portfolio.portfolioValue),
    gain:
      portfolio.investedCapital > 0
        ? change(portfolio.portfolioValue, portfolio.investedCapital, signed)
        : null,
    invested: portfolio.investedCapital > 0 ? money(portfolio.investedCapital) : null,
    positions: shown.map((position) => ({
      ...position,
      share: formatPercent(position.weight, { digits: 1 }),
    })),
    chart: chart(
      drawn.map((point) => point.investment),
      drawn.map((point) => (point.opening ? 'inicio' : axisMonth(point, range, includeYear))),
      drawn.map((point) => (point.opening ? 'Inicio' : monthNameAt(point, includeYear))),
      money,
      state.currency || 'EUR',
      'de la cartera',
    ),
    gains:
      customStart(range) && includeYear
        ? null
        : {
            values: drawn.map((point) => round2(point.investment - point.invested)),
            texts: drawn.map((point) =>
              point.invested > 0
                ? change(point.investment, point.invested, signed).text
                : signed(round2(point.investment - point.invested)),
            ),
            invested: drawn.map((point) => money(point.invested)),
          },
    empty:
      portfolio.portfolioValue <= 0 &&
      !ranked.length &&
      !drawn.some((point) => point.year < period.year && point.investment > 0),
  }
}

const WEEKDAY = new Intl.DateTimeFormat('es-ES', { weekday: 'short', timeZone: 'UTC' })

/** «hoy», «sáb», or «oct» for a movement dated in another month than the one it counts in. */
function recentDayLabel(date: string, period: Period, today: string): string {
  if (date === today) return 'hoy'
  const month = Number(date.slice(5, 7))
  if (month !== period.month || Number(date.slice(0, 4)) !== period.year) {
    return SHORT_MONTHS[month - 1] ?? ''
  }
  return WEEKDAY.format(new Date(`${date}T00:00:00Z`))
}

function recentBlock(
  transactions: Transaction[],
  categories: readonly Category[],
  period: ReturnType<typeof shownPeriod>,
  money: (value: number) => string,
  signed: (value: number) => string,
  today: string,
): NeonDashboardViewModel['recent'] {
  const items = latestFirst(transactions.filter((tx) => inPeriod(tx, period)))
    .slice(0, RECENT_LIMIT)
    .map((tx, index, list) => {
      const date = String(tx.date)
      return {
        id: tx.id,
        type: tx.type,
        description: tx.description || '—',
        category: categoryNameOf(categories, tx.categoryId),
        date: formatDayMonth(date),
        day: String(Number(date.slice(8, 10))),
        dayLabel: recentDayLabel(date, period, today),
        newDay: index === 0 || String(list[index - 1]!.date) !== date,
        // A saving moves money between accounts: no sign.
        amount: isTransfer(tx.type)
          ? money(Math.abs(Number(tx.amount || 0)))
          : signed(signedAmount(tx)),
      }
    })

  return { items, empty: `Aún no hay movimientos ${monthPhrase(period)}.` }
}

function categoriesBlock(
  state: State,
  period: Period,
  money: (value: number) => string,
): NeonDashboardViewModel['categories'] {
  const spent = new Map<string, number>()
  state.transactions
    .filter((tx) => isSpending(tx.type) && inPeriod(tx, period))
    .forEach((tx) => {
      const key = tx.categoryId ?? ''
      spent.set(key, (spent.get(key) ?? 0) + Number(tx.amount || 0))
    })
  // The limit of a category that month is a derived reading of its cells (#609).
  const limits = new Map<string, number>()
  for (const category of categoriesOfKind(state.categories, 'expense')) {
    const limit = plannedAmount(state.budgetCells, category.id, period.year, period.month)
    if (limit > 0) limits.set(category.id, limit)
  }

  return [...new Set([...spent.keys(), ...limits.keys()])]
    .map((key) => ({
      category: categoryNameOf(state.categories, key || null),
      amount: round2(spent.get(key) ?? 0),
      limit: limits.get(key) ?? 0,
    }))
    .sort((a, b) => b.amount - a.amount || b.limit - a.limit)
    .slice(0, CATEGORY_LIMIT)
    .map(({ category, amount, limit }) => ({
      category,
      spent: money(amount),
      limit: limit > 0 ? money(limit) : null,
      width: limit > 0 ? round2(Math.min(amount / limit, 1) * 100) : 0,
      over: limit > 0 && amount > limit,
    }))
}

function goalsBlock(
  state: State,
  period: Period,
  money: (value: number) => string,
  today: string,
  investmentToday: InvestmentToday | undefined,
  ledgers: AccountLedgers,
): NeonDashboardViewModel['goals'] {
  if (!state.goals?.length) return []
  const row = (goal: {
    key: string
    name: string
    progress: number
    met: boolean
    target: number
    due: string | null
  }) => {
    const progress = Math.max(goal.progress, 0)
    const detail = goal.due
      ? `de ${money(goal.target)} · para ${goal.due}`
      : `de ${money(goal.target)}`
    return {
      key: goal.key,
      name: goal.name,
      progress: formatPercent(progress, { digits: 0 }),
      width: round2(progress),
      detail: goal.met ? 'Objetivo alcanzado' : detail,
    }
  }
  const due = new Map(goalPlans(state).map((plan) => [plan.id, plan.due]))
  const savings = buildSavingGoals(state).map((goal) => {
    const month = due.get(goal.id) ?? null
    return row({ ...goal, key: goal.id, due: month === null ? null : monthLabel(month) })
  })
  // The net worth goals of older versions, which Objetivos no longer edits.
  const now = new Date(`${today}T12:00:00`)
  const netWorth = buildGoalsViewModel(state, period.month, now, investmentToday, ledgers)
    .net.rows.filter((goal) => goal.defined)
    .map((goal) => row({ ...goal, due: String(goal.goal.targetYear) }))
  return [...savings, ...netWorth]
}
