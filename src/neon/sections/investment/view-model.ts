import { monthEnd, periodAt } from '../../../domain/investment/account-ledger'
import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import { isTrade } from '../../../domain/transactions/movement-types'
import { accountingYear } from '../../../domain/transactions/registry'
import { convertedFee } from '../../../domain/investment/operation-exchange'
import type { AccountPosition } from '../../../domain/investment/positions'
import type { QuoteStatusSummary } from '../../../domain/investment/quote-status'
import type {
  InvestmentDashboardViewModel,
  ReturnMode,
} from '../../../domain/investment/view-model'
import {
  currencySymbol,
  formatMoney,
  formatMonthName,
  formatNumber,
  formatPercent,
  formatShortDate,
  formatSignedMoney,
  formatStamp,
  MINUS,
} from '../../../lib/format'
import { ALL_MONTHS, type Month } from '../../../lib/month'
import { round8 } from '../../../lib/number'
import { axisMonths, SHORT_MONTHS, shortMonthYear } from '../../ui/chart-range'
import { niceStep } from '../../ui/line-chart'
import type { State } from '../../../scripts/types'
import { round2 } from '../../../scripts/utils'

// The cover of Inversión (artboard «Inversión · 2560 px», #437): what
// the portfolio is worth and how it has done in the period, its evolution, each
// position and the worst fall. Everything here is words and figures already
// formatted; the components only lay them out.

export type Tone = 'gain' | 'loss' | 'neutral'

/** Gain, loss or neither: a cent either way is still nothing. */
export function toneOf(value: number): Tone {
  return value > 0.005 ? 'gain' : value < -0.005 ? 'loss' : 'neutral'
}

/**
 * The result of a holding as text: the gain, its return over what
 * went in (blank when nothing went in: there is no return to speak of) and the
 * tone. One formatter for every list that shows a result.
 */
export function resultFigures(
  figures: { gain: number; invested: number; returnPct: number },
  currency: string,
) {
  return {
    gain: formatSignedMoney(figures.gain, currency),
    ret: figures.invested > 0 ? signedPct(figures.returnPct) : '',
    tone: toneOf(figures.gain),
  }
}

/** Said under a list of positions when some have no quote. */
export const UNPRICED_NOTE =
  'Sin cotización: el valor es la parte que le toca del valor de la cuenta.'

/** How a position in another currency reached its value, written out. */
export interface ConversionLine {
  /** «2.000,00 US$», what it is worth in its own currency. */
  amount: string
  /** «cambio 0,9368 del 23 dic 2026», or what is wrong with it. */
  rate: string
  /** The rate is late or missing. */
  warning: boolean
  title?: string
}

/** Null for a position priced in the base currency. */
export function conversionLine({
  conversion,
}: Pick<AccountPosition, 'conversion'>): ConversionLine | null {
  if (!conversion) return null
  const amount = formatMoney(conversion.amount, conversion.currency)
  const { rate } = conversion
  if (!rate) {
    return {
      amount,
      rate: 'sin tipo de cambio, valor estimado',
      warning: true,
      title: 'Sin tipo de cambio: el valor es la parte que le toca del valor de la cuenta.',
    }
  }
  // Four decimals, or the figures that matter of a small unit (0,005786 for the yen).
  const figure = formatNumber(rate.rate, rate.rate < 0.1 ? 6 : 4)
  const date = formatShortDate(rate.date)
  return rate.stale
    ? {
        amount,
        rate: `cambio atrasado: ${figure} del ${date}`,
        warning: true,
        title: 'No se pudo consultar el tipo de hoy: se usa el último conocido.',
      }
    : { amount, rate: `cambio ${figure} del ${date}`, warning: false }
}

/** The text colour of each tone. */
export const TONE_TEXT: Record<Tone, string> = {
  gain: 'text-gain',
  loss: 'text-loss',
  neutral: 'text-text',
}

/** «+17,5 %»: the cover's percentages carry one decimal and always a sign. */
export function signedPct(value: number, digits = 1): string {
  return formatPercent(value, { digits, signed: true })
}

/** A simple return; «—» when nothing went in, for «0 %» would say it neither won nor lost. */
export function returnText(pct: number, invested: number): string {
  return invested > 0 ? signedPct(pct) : '—'
}

/** The tone of a simple return: its gain's, or neutral when nothing went in and it reads «—». */
function returnTone(gain: number, invested: number): Tone {
  return invested > 0 ? toneOf(gain) : 'neutral'
}

/** «Vale hoy», or «Valor a 31 dic 2024» when the figures are another year's (`when`, from `formatAsOf`). */
export function valueLabel(when: string): string {
  return when === 'hoy' ? 'Vale hoy' : `Valor ${when}`
}

const NBSP = '\u00a0'
/** The chart's view box: wide and low, with room on the right for the end labels. */
export const CHART_WIDTH = 1400
export const CHART_HEIGHT = 320
const PAD = { left: 70, right: 150, top: 24, bottom: 30 }
/** From this many points on, the axis skips months. */
const CHART_MONTHS = 13
/** End labels closer than this (view box units) are pushed apart. */
const END_GAP = 46

/** Indices into the chart points of the worst fall: from its peak to its trough. */
export interface Drawdown {
  peak: number
  trough: number
  /** The first point back at the peak, or null while it hasn't recovered. */
  recovery: number | null
  /** The fall as a fraction: −0.12 for a 12 % fall. */
  depth: number
}

export interface ChartLine {
  key: 'value' | 'invested' | 'benchmark'
  d: string
  dashed: boolean
}

type EndTone = 'value' | 'invested' | 'benchmark'

/** An index drawn against the portfolio, on the same points and scale. */
export interface ChartBenchmark {
  name: string
  values: readonly number[]
}

/** Where a point is, as shares (0–100) of the width and the height from above. */
export interface ChartPoint {
  left: number
  top: number
}

export interface PortfolioChart {
  viewBox: string
  /** Back to front: the invested capital under the portfolio. */
  lines: ChartLine[]
  /** Round values with their gridline; `top` is the share of the height from above (0–100). */
  grid: Array<{ value: number; top: number; text: string }>
  /** The zero line of the TWR view; null in euros. */
  zero: string | null
  /** Months of the axis; `left` is the share of the width (0–100). */
  months: Array<{ left: number; text: string }>
  /** The portfolio line closed along the bottom, for the fading area. */
  area: string
  /** Every point of the portfolio line, as shares of the width and the height. */
  points: ChartPoint[]
  /** Each line's name after its last point, with what it ends at; the portfolio's is over the chart. */
  ends: Array<{ name: string; figure: string; top: number; tone: EndTone }>
  /** Today's point of the portfolio line. */
  dot: { x: number; y: number }
  /** The trough of the worst fall, with the fall written under it. */
  drop: { x: number; y: number; left: number; top: number; text: string } | null
  /** What the chart says, for screen readers. */
  label: string
}

const round1 = (value: number) => Math.round(value * 10) / 10
const share = (value: number, total: number) => Math.round((value / total) * 10000) / 100

/** Where the gridlines start and end, in view box units. */
export const GRID_START = PAD.left
export const GRID_END = CHART_WIDTH - PAD.right

/** Where the axis values end and the end labels start, as a share of the width. */
export const AXIS_LABEL_LEFT = share(PAD.left - 8, CHART_WIDTH)
export const END_LABEL_LEFT = share(CHART_WIDTH - PAD.right + 14, CHART_WIDTH)

/** The decimals that write every multiple of a step from `niceStep` (0,25 needs two). */
const stepDigits = (step: number) =>
  [0, 1, 2].find((digits) => Number.isInteger(round8(step * 10 ** digits))) ?? 3

function axisText(value: number, digits: number, method: ReturnMode, currency: string): string {
  return method === 'simple'
    ? `${formatNumber(value, digits)}${NBSP}${currencySymbol(currency)}`
    : formatPercent(value, { digits, signed: true })
}

/** What the chart draws: the portfolio and, in euros, what went into it. */
function chartSeries(
  vm: InvestmentDashboardViewModel,
  method: ReturnMode,
  twr: readonly number[],
): { value: readonly number[]; invested: readonly number[] | null } {
  return method === 'simple'
    ? { value: vm.valueSeries[0].values, invested: vm.valueSeries[1].values }
    : { value: twr, invested: null }
}

/**
 * The evolution of the period. In euros, what the portfolio is worth against
 * what went into it (dashed); in TWR, the cumulative return (`twrSeries`) over
 * the zero line. One point per month end of the period.
 */
export function portfolioChart(
  vm: InvestmentDashboardViewModel,
  method: ReturnMode,
  twr: readonly number[],
  drawdown: Drawdown | null,
  benchmark: ChartBenchmark | null = null,
  when = 'hoy',
): PortfolioChart {
  const isSimple = method === 'simple'
  const { value, invested } = chartSeries(vm, method, twr)
  const index = benchmark && benchmark.values.length > 1 ? benchmark.values : null
  const all = [...value, ...(invested ?? []), ...(index ?? []), ...(isSimple ? [] : [0])]
  let low = Math.min(...all)
  let high = Math.max(...all)
  // Below a cent or a hundredth of a point there is nothing to tell apart.
  const step = Math.max(0.01, niceStep((high - low || Math.abs(high) || 1) / 4))
  const digits = stepDigits(step)
  low = Math.floor(low / step) * step
  high = Math.ceil(high / step) * step
  if (high === low) high = low + step

  const count = value.length
  const x = (index: number) =>
    round1(PAD.left + (count > 1 ? index / (count - 1) : 1) * (CHART_WIDTH - PAD.left - PAD.right))
  const y = (amount: number) =>
    round1(PAD.top + (1 - (amount - low) / (high - low)) * (CHART_HEIGHT - PAD.top - PAD.bottom))
  const path = (values: readonly number[]) =>
    values.map((amount, index) => `${index ? 'L' : 'M'}${x(index)} ${y(amount)}`).join(' ')
  const hLine = (amount: number) => `M${PAD.left} ${y(amount)} H${CHART_WIDTH - PAD.right}`

  const grid: PortfolioChart['grid'] = []
  for (let amount = low; amount <= high + step / 1000; amount += step) {
    const rounded = Math.round(amount * 1000) / 1000
    grid.push({
      value: rounded,
      top: share(y(rounded), CHART_HEIGHT),
      text: axisText(rounded, digits, method, vm.currency),
    })
  }

  const last = count - 1
  const ends: Array<{ name: string; figure: string; y: number; tone: EndTone }> = [
    {
      name: 'Tu cartera',
      figure: '',
      y: y(value[last]),
      tone: 'value',
    },
  ]
  if (index && benchmark) {
    const end = index.length - 1
    ends.push({
      name: benchmark.name,
      figure: isSimple ? formatMoney(index[end], vm.currency) : signedPct(index[end]),
      y: y(index[end]),
      tone: 'benchmark',
    })
  }
  if (invested) {
    ends.push({
      name: 'Aportado',
      figure: formatMoney(vm.investedCapital, vm.currency),
      y: y(invested[last]),
      tone: 'invested',
    })
  }
  ends.sort((a, b) => a.y - b.y)
  for (let index = 1; index < ends.length; index++) {
    if (ends[index].y - ends[index - 1].y < END_GAP) ends[index].y = ends[index - 1].y + END_GAP
  }
  // Three labels near the bottom would run out of the chart: they stack up from it instead.
  for (let index = ends.length - 1, limit = CHART_HEIGHT - PAD.bottom; index >= 0; index--) {
    ends[index].y = Math.min(ends[index].y, limit)
    limit = ends[index].y - END_GAP
  }

  const lines: ChartLine[] = []
  if (invested) lines.push({ key: 'invested', d: path(invested), dashed: true })
  if (index) lines.push({ key: 'benchmark', d: path(index), dashed: false })
  lines.push({ key: 'value', d: path(value), dashed: false })

  // The fall is measured on the TWR index: on the line in euros, contributions
  // would hide it, so only the TWR view marks it.
  const trough = !isSimple && drawdown && drawdown.trough < count ? drawdown.trough : null
  const label = chartLabel(vm, method, value, when)
  const benchmarkEnd = ends.find((end) => end.tone === 'benchmark')
  return {
    viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`,
    lines,
    grid,
    zero: isSimple ? null : hLine(0),
    area: `${path(value)} L${x(last)} ${CHART_HEIGHT - PAD.bottom} L${x(0)} ${CHART_HEIGHT - PAD.bottom} Z`,
    points: value.map((amount, index) => ({
      left: share(x(index), CHART_WIDTH),
      top: share(y(amount), CHART_HEIGHT),
    })),
    months: axisMonths(vm.chartPoints.map(periodAt), CHART_MONTHS).map(({ index, text }) => ({
      left: share(x(index), CHART_WIDTH),
      text,
    })),
    ends: ends.map((end) => ({
      name: end.name,
      figure: end.figure,
      top: share(end.y, CHART_HEIGHT),
      tone: end.tone,
    })),
    dot: { x: x(last), y: y(value[last]) },
    drop:
      trough === null || !drawdown
        ? null
        : {
            x: x(trough),
            y: y(value[trough]),
            left: share(x(trough), CHART_WIDTH),
            top: share(y(value[trough]) + 22, CHART_HEIGHT),
            text: signedPct(drawdown.depth * 100),
          },
    label: benchmarkEnd
      ? `${label} Último dato de ${benchmarkEnd.name}: ${benchmarkEnd.figure}.`
      : label,
  }
}

/** What the evolution chart says, for screen readers. */
function chartLabel(
  vm: InvestmentDashboardViewModel,
  method: ReturnMode,
  value: readonly number[],
  when: string,
): string {
  return method === 'simple'
    ? `Lo que vale tu cartera frente a lo que has puesto, ${formatMoney(vm.investedCapital, vm.currency)}. ${when.charAt(0).toUpperCase()}${when.slice(1)} vale ${formatMoney(vm.portfolioValue, vm.currency)}.`
    : `Rentabilidad TWR acumulada de tu cartera ${when}: ${signedPct(value[value.length - 1])}.`
}

/**
 * The mobile chart (artboard «Inversión · móvil · Pixel 10»): edge to edge and
 * 266 px tall, the portfolio as a thick line over an area that fades out and
 * what went in as a dashed one, with no gridlines or figures beside it and
 * only months on the axis. The top 40 px are left for the lead figure, which
 * sits over it. The view box is stretched to its box, so units are px of
 * height and a fraction of the width (the line stops short of the right edge
 * so today's dot isn't clipped); the points that must stay round are placed
 * by share and drawn in HTML.
 */
export const COMPACT_WIDTH = 400
export const COMPACT_HEIGHT = 266
const COMPACT_PAD = { top: 40, bottom: 34, right: 12 }
/** From this many points on, the axis skips months, so the labels don't touch. */
const COMPACT_MONTHS = 5

export interface CompactChart {
  viewBox: string
  /** Back to front: the invested capital under the portfolio. */
  lines: ChartLine[]
  /** The portfolio line closed along the bottom, for the fading area. */
  area: string
  /** Month labels; `left` is the share of the width. */
  months: Array<{ left: number; text: string }>
  /** Every point of the portfolio line. */
  points: ChartPoint[]
  /** What the chart says, for screen readers. */
  label: string
}

export function compactChart(
  vm: InvestmentDashboardViewModel,
  method: ReturnMode,
  twr: readonly number[],
  when = 'hoy',
): CompactChart {
  const isSimple = method === 'simple'
  const { value, invested } = chartSeries(vm, method, twr)
  const all = [...value, ...(invested ?? []), ...(isSimple ? [] : [0])]
  const min = Math.min(...all)
  const max = Math.max(...all)
  const margin = (max - min || Math.abs(max) * 0.1 || 1) * 0.02
  // In euros it only goes below zero when more came out than went in.
  const low = isSimple && min >= 0 ? Math.max(0, min - margin) : min - margin
  const high = max + margin

  const count = value.length
  const last = count - 1
  const x = (index: number) =>
    round1((count > 1 ? index / last : 1) * (COMPACT_WIDTH - COMPACT_PAD.right))
  const y = (amount: number) =>
    round1(
      COMPACT_PAD.top +
        (1 - (amount - low) / (high - low)) *
          (COMPACT_HEIGHT - COMPACT_PAD.top - COMPACT_PAD.bottom),
    )
  const path = (values: readonly number[]) =>
    values.map((amount, index) => `${index ? 'L' : 'M'}${x(index)} ${y(amount)}`).join(' ')

  const lines: ChartLine[] = []
  if (invested) lines.push({ key: 'invested', d: path(invested), dashed: true })
  lines.push({ key: 'value', d: path(value), dashed: false })
  return {
    viewBox: `0 0 ${COMPACT_WIDTH} ${COMPACT_HEIGHT}`,
    lines,
    area: `${path(value)} L${x(last)} ${COMPACT_HEIGHT} L0 ${COMPACT_HEIGHT} Z`,
    months: axisMonths(vm.chartPoints.map(periodAt), COMPACT_MONTHS).map(({ index, text }) => ({
      left: share(x(index), COMPACT_WIDTH),
      text,
    })),
    points: value.map((amount, index) => ({
      left: share(x(index), COMPACT_WIDTH),
      top: share(y(amount), COMPACT_HEIGHT),
    })),
    label: chartLabel(vm, method, value, when),
  }
}

export interface LeadFigure {
  /** What the portfolio is worth, in whole euros: «101.780 €». */
  value: string
  /** The gain in euros under the simple return; empty in TWR. */
  gain: string
  /** The return: simple over what went in, or the cumulative TWR. */
  ret: string
  tone: Tone
  /** The tone of `ret`: neutral when there is no return to tell. */
  retTone: Tone
  /** The gain as an arrow: up unless it is a loss. */
  falling: boolean
  /** The date of the point being looked at; null at today's. */
  when: string | null
}

const wholeMoney = (value: number, currency: string) =>
  `${formatNumber(value, 0)}${NBSP}${currencySymbol(currency)}`

/** What a gain is counted from: everything put in, or what there was when the period began. */
export type GainBasis = 'total' | 'period'

/**
 * What was won between the first point and `at`, once what went in or came out is discounted,
 * and that as a percentage of `base`: what there was plus what went in.
 */
function periodGain(
  values: readonly number[],
  invested: readonly number[],
  at = values.length - 1,
): { gain: number; base: number; returnPct: number } {
  const flows = invested[at] - invested[0]
  const gain = values[at] - values[0] - flows
  const base = values[0] + Math.max(0, flows)
  return { gain, base, returnPct: base > 0 ? (gain / base) * 100 : 0 }
}

/**
 * The figures over the chart: what the portfolio is worth, and its gain and
 * return. Idle (`index` null) they are today's; looking at a point of the chart
 * (`index`) they are that month's close: its value, and the return on what had
 * gone in by then. With `basis` «period», the gain is the one since the period began.
 */
export function leadFigure(
  vm: InvestmentDashboardViewModel,
  method: ReturnMode,
  twr: readonly number[],
  index: number | null,
  basis: GainBasis = 'total',
): LeadFigure {
  const isSimple = method === 'simple'
  const values = vm.valueSeries[0].values
  const at = index === null ? null : Math.max(0, Math.min(values.length - 1, index))
  const worth = at === null ? vm.portfolioValue : values[at]
  let gain = vm.gain
  let ret = isSimple ? vm.displayReturn : (twr.at(-1) ?? 0)
  let invested = vm.investedCapital
  if (at !== null) {
    invested = vm.valueSeries[1].values[at]
    gain = worth - invested
    ret = isSimple ? (invested > 0 ? (gain / invested) * 100 : 0) : (twr[at] ?? 0)
  }
  if (isSimple && basis === 'period') {
    const period = periodGain(values, vm.valueSeries[1].values, at ?? undefined)
    gain = period.gain
    invested = period.base
    ret = period.returnPct
  }
  const shown = isSimple ? gain : ret
  return {
    value: wholeMoney(worth, vm.currency),
    gain: isSimple
      ? `${gain > 0.005 ? '+' : gain < -0.005 ? MINUS : ''}${wholeMoney(Math.abs(gain), vm.currency)}`
      : '',
    ret: isSimple ? returnText(ret, invested) : signedPct(ret),
    tone: toneOf(shown),
    retTone: isSimple ? returnTone(gain, invested) : toneOf(ret),
    falling: shown < -0.005,
    when: at === null ? null : shortMonthYear(periodAt(vm.chartPoints[at])),
  }
}

/**
 * How far the portfolio is from the index at a point of the chart (the last when `index` is
 * null): in euros, or in points of TWR. Null without an index over the same points.
 */
export function benchmarkGap(
  mine: readonly number[],
  theirs: readonly number[],
  method: ReturnMode,
  currency: string,
  index: number | null,
): { text: string; tone: Tone } | null {
  if (theirs.length < 2 || theirs.length !== mine.length) return null
  const at = index === null ? mine.length - 1 : Math.max(0, Math.min(mine.length - 1, index))
  const gap = mine[at] - theirs[at]
  if (method === 'twr') {
    // The tone is that of the figure as it reads: «0,0 pt» neither wins nor loses.
    return {
      text: signedPct(gap).replace(/\s%$/, `${NBSP}pt`),
      tone: toneOf(Math.round(gap * 10) / 10),
    }
  }
  const whole = Math.round(gap)
  const sign = whole > 0 ? '+' : whole < 0 ? MINUS : ''
  return { text: `${sign}${wholeMoney(Math.abs(whole), currency)}`, tone: toneOf(whole) }
}

/** A fall counts from 5 % down; smaller ones are noise. */
const DRAWDOWN_THRESHOLD = 0.05

/**
 * The worst fall of the period on the TWR index, so contributions don't hide
 * it: from a peak to the lowest point before the index is back at that peak.
 * `cumulative` is the cumulative TWR in % per chart point.
 */
export function maxDrawdown(cumulative: readonly number[]): Drawdown | null {
  const index = cumulative.map((pct) => 1 + pct / 100)
  let worst: Drawdown | null = null
  let peak = 0
  let trough = 0
  const close = (recovery: number | null) => {
    const depth = (index[trough] - index[peak]) / index[peak]
    if (-depth > DRAWDOWN_THRESHOLD && (!worst || depth < worst.depth)) {
      worst = { peak, trough, recovery, depth }
    }
  }
  for (let point = 1; point < index.length; point++) {
    if (index[point] >= index[peak]) {
      if (trough !== peak) close(point)
      peak = trough = point
    } else if (index[point] < index[trough]) {
      trough = point
    }
  }
  if (trough !== peak) close(null)
  return worst
}

export interface CardRow {
  label: string
  value: string
  tone: Tone
}

/** A card under the positions: a title and its rows of label and figure. */
export interface Card {
  id: string
  title: string
  rows: readonly CardRow[]
}

/** «Caídas máximas»: the worst fall, what it meant in money on the peak and its recovery; empty without one. */
export function dropRows(
  drawdown: Drawdown | null,
  values: readonly number[],
  currency: string,
): CardRow[] {
  if (!drawdown) return []
  const months = drawdown.recovery === null ? null : drawdown.recovery - drawdown.peak
  return [
    { label: 'Peor caída', value: signedPct(drawdown.depth * 100), tone: 'loss' },
    {
      label: 'En dinero',
      value: formatSignedMoney((values[drawdown.peak] ?? 0) * drawdown.depth, currency),
      tone: 'loss',
    },
    {
      label: 'Recuperación',
      value: months === null ? 'Sin recuperar' : months === 1 ? '1 mes' : `${months} meses`,
      tone: 'neutral',
    },
  ]
}

/**
 * What every list of holdings shows of one row (an account, an instrument, a
 * type): its weight, value and result, as text and as the numbers they sort by.
 */
export interface HoldingFigures {
  weight: string
  /** Share of the portfolio, 0–100, for the weight bar. */
  weightPct: number
  value: string
  gain: string
  ret: string
  tone: Tone
  gainValue: number
}

export interface AccountRow extends HoldingFigures {
  id: string
  name: string
  /** «2 posiciones»: how many the account holds; null when it holds none. */
  holdings: string | null
  /** «VWCE · BTC · +2»: which ones, by value; null when it holds none. */
  contents: string | null
  /** The gain of the period month by month; null with nothing to join. */
  spark: GainSpark | null
  /** The sparkline in words: the return of the period, once what went in is discounted. */
  sparkLabel: string
  openLabel: string
}

export const TONE_STROKE: Record<Tone, string> = {
  gain: 'var(--color-gain)',
  loss: 'var(--color-loss)',
  neutral: 'var(--color-text)',
}

export const SPARK_WIDTH = 120
export const SPARK_HEIGHT = 36

export function sparkPath(values: readonly number[]): string {
  if (values.length < 2) return ''
  const min = Math.min(...values)
  const range = Math.max(...values) - min || 1
  return values
    .map((value, index) => {
      const x = round1((index / (values.length - 1)) * SPARK_WIDTH)
      const y = round1(SPARK_HEIGHT - 4 - ((value - min) / range) * (SPARK_HEIGHT - 8))
      return `${index ? 'L' : 'M'}${x} ${y}`
    })
    .join(' ')
}

export const GAIN_SPARK = { width: 140, height: 50 } as const

/** A small line of a gain since its period began: always from zero, with the zero drawn. */
export interface GainSpark {
  line: string
  /** The line closed along the zero. */
  area: string
  /** Where the zero falls, in the box of `GAIN_SPARK`. */
  zero: number
  end: { x: number; y: number }
}

/** `gains` may start anywhere: what counts is how much it moved since its first point. */
export function gainSpark(gains: readonly number[]): GainSpark | null {
  if (gains.length < 2) return null
  // Room for the end dot on the right and for the stroke above and below.
  const PAD = 4
  const since = gains.map((gain) => gain - gains[0])
  const top = Math.max(...since)
  const range = top - Math.min(...since)
  const right = GAIN_SPARK.width - PAD
  const inner = GAIN_SPARK.height - PAD * 2
  const y = (gain: number) =>
    round1(range ? PAD + ((top - gain) / range) * inner : GAIN_SPARK.height / 2)
  const points = since.map((gain, index) => ({
    x: round1((index / (since.length - 1)) * right),
    y: y(gain),
  }))
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${point.x} ${point.y}`).join(' ')
  const zero = y(0)
  return {
    line,
    area: `${line} L${right} ${zero} L0 ${zero} Z`,
    zero,
    end: points[points.length - 1],
  }
}

/** How many symbols an account's row names before it counts the rest. */
const CONTENTS_SHOWN = 3

function contentsText(positions: readonly AccountPosition[]): string | null {
  if (!positions.length) return null
  const symbols = positions.toSorted((a, b) => b.value - a.value).map(({ symbol }) => symbol)
  const rest = symbols.length - CONTENTS_SHOWN
  return [...symbols.slice(0, CONTENTS_SHOWN), ...(rest > 0 ? [`+${rest}`] : [])].join(' · ')
}

/**
 * The investment accounts of the analysed month, in the domain's order (by value). The
 * evolution is the period's: from what it was worth when it began, discounting what
 * went in since, so a purchase doesn't read as a gain.
 */
export function accountRows(
  vm: InvestmentDashboardViewModel,
  basis: GainBasis = 'total',
): AccountRow[] {
  return vm.accounts.map((account) => {
    const values = account.evolution.map((point) => point.value)
    const invested = account.evolution.map((point) => point.invested)
    const period = periodGain(values, invested)
    const change = period.base > 0 ? signedPct(period.returnPct) : 'sin porcentaje'
    const result = basis === 'period' ? { ...period, invested: period.base } : account
    const held = vm.positions.filter(({ accountId }) => accountId === account.id)
    const count = held.length
    return {
      id: account.id,
      name: account.name,
      holdings: count ? `${count} ${count === 1 ? 'posición' : 'posiciones'}` : null,
      contents: contentsText(held),
      weight: formatPercent(account.weight, { digits: 1 }),
      weightPct: account.weight,
      value: formatMoney(account.value, vm.currency),
      ...resultFigures(result, vm.currency),
      spark: gainSpark(values.map((value, index) => value - invested[index])),
      sparkLabel: `${account.name}: ${change} en el periodo`,
      openLabel: `Ver ${account.name}`,
      gainValue: result.gain,
    }
  })
}

export type SortKey = 'weight' | 'gain'
export type SortDirection = 'desc' | 'asc'

export const SORT_OPTIONS: ReadonlyArray<{ value: SortKey; label: string }> = [
  { value: 'weight', label: 'Peso' },
  { value: 'gain', label: 'Ganancia' },
]
export const DIRECTION_OPTIONS: ReadonlyArray<{ value: SortDirection; label: string }> = [
  { value: 'desc', label: 'De mayor a menor' },
  { value: 'asc', label: 'De menor a mayor' },
]

/** «Peso · mayor a menor», the sort button's label. */
export function sortLabel(key: SortKey, direction: SortDirection): string {
  const name = SORT_OPTIONS.find((option) => option.value === key)?.label ?? ''
  return `${name} · ${direction === 'asc' ? 'menor a mayor' : 'mayor a menor'}`
}

/** Sorts rows, sections or anything measured by weight or gain. */
export function sortByKey<T>(
  items: readonly T[],
  key: SortKey,
  direction: SortDirection,
  measured: (item: T) => Pick<HoldingFigures, 'weightPct' | 'gainValue'>,
): T[] {
  const sign = direction === 'asc' ? 1 : -1
  const measure = (item: T) => measured(item)[key === 'gain' ? 'gainValue' : 'weightPct']
  return items.toSorted((a, b) => sign * (measure(a) - measure(b)))
}

/**
 * «Comisiones»: what the investment movements of the period paid in fees, from after the month
 * end `from` up to the analysed month, and that against what went in; empty when it was nothing.
 */
export function feeRows(
  state: State,
  month: Month,
  investedCapital: number,
  { from, label }: { from: number; label: string },
): CardRow[] {
  const last = monthEnd(state.year, month)
  const fees = state.transactions
    .filter((tx) => {
      const at = monthEnd(accountingYear(tx) ?? state.year, tx.month)
      return isTrade(tx.type) && at > from && at <= last
    })
    .reduce((sum, tx) => sum + convertedFee(tx), 0)
  if (round2(fees) === 0) return []
  return [
    {
      label: `Pagadas · ${label}`,
      value: formatMoney(round2(fees), baseCurrencyOf(state)),
      tone: 'neutral',
    },
    {
      label: 'Sobre lo aportado',
      value: investedCapital > 0 ? formatPercent((fees / investedCapital) * 100) : '—',
      tone: 'neutral',
    },
  ]
}

/** The cards with something to tell. */
export function coverCards(drops: readonly CardRow[], fees: readonly CardRow[]): Card[] {
  return [
    { id: 'investment-drops', title: 'Caídas máximas', rows: drops },
    { id: 'investment-fees', title: 'Comisiones', rows: fees },
  ].filter((card) => card.rows.length)
}

export interface QuoteNotice {
  /** Some quote is late: the figures use the last valid price. */
  late: boolean
  /** What the header shows next to the dot. */
  text: string
  /** The same in one short line, for the mobile cover: «Retrasadas · 27 nov, 20:26». */
  short: string
  /** The longer explanation, on hover. */
  title: string
}

/** «9 oct, 17:45» from a quote's instant. */
function quoteStamp(instant: string, timeZone?: string): string {
  const match = formatStamp(instant, timeZone).match(/^(\d+)\/(\d+), (.+)$/)
  if (!match) return ''
  return `${Number(match[1])} ${SHORT_MONTHS[Number(match[2]) - 1]}, ${match[3]}`
}

/**
 * How fresh the prices are. Quotes are never real time: with every quote up to
 * date the header only says when the last one came; with any late, it warns
 * that the figures use the last valid price. Null without quotes.
 */
export function quoteNotice(
  summary: QuoteStatusSummary | null,
  timeZone?: string,
): QuoteNotice | null {
  if (!summary) return null
  const stamp = quoteStamp(summary.latest, timeZone)
  return summary.status === 'fresh'
    ? { late: false, text: stamp, short: stamp, title: `Cotizaciones del ${stamp}` }
    : {
        late: true,
        text: `Cotizaciones retrasadas · último precio del ${stamp}`,
        short: `Retrasadas · ${stamp}`,
        title: 'Alguna cotización llega con retraso: se muestra el último precio válido',
      }
}

export interface PeriodOption {
  value: Month
  label: string
}

/** The months the period can end at: up to today in the current year, all of a closed one. */
export function periodOptions(year: number, now: Date): PeriodOption[] {
  const last = year === now.getFullYear() ? now.getMonth() + 1 : 12
  const months = ALL_MONTHS.filter((month) => month <= last)
  return months.map((month) => ({
    value: month,
    label: formatMonthName(month),
  }))
}
