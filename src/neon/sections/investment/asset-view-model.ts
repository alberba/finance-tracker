import type { InvestmentEntryPreset } from '../../../composables/useEntrySheet'
import { operationDefaults } from '../../../domain/investment/operation-defaults'
import { convertedFee } from '../../../domain/investment/operation-exchange'
import { returnPercent } from '../../../domain/investment/return-percent'
import type { PositionEvolution } from '../../../domain/investment/position-evolution'
import type { AccountPosition, UninstrumentedHolding } from '../../../domain/investment/positions'
import { isTrade } from '../../../domain/transactions/movement-types'
import type {
  InvestmentAccount,
  InvestmentDashboardViewModel,
} from '../../../domain/investment/view-model'
import { accountsOfKind } from '../../../lib/accounts'
import { movementBelongsToInvestmentAsset } from '../../../lib/finance-core'
import {
  formatAveragePrice,
  formatAxisMoney,
  formatHeldUnits,
  formatMoney,
  formatPercent,
  formatShortDate,
  formatSignedMoney,
} from '../../../lib/format'
import { round2 } from '../../../lib/number'
import type { State, Transaction } from '../../../scripts/types'
import { buildLineChart, type LabelledLineChart } from '../../ui/line-chart'
import { groupByYear, isOperation, newestFirst, type AssetYear } from './movements'
import {
  conversionLine,
  resultFigures,
  sparkPath,
  UNPRICED_NOTE,
  valueLabel,
  type ConversionLine,
  type Tone,
} from './view-model'

// The detail of an asset in Inversión (artboard «Inversión · detalle de
// activo (VWCE) · 2560 px», #439): what it is worth and how it did, month by
// month, a few figures and the operations by year. Everything here is words and
// figures already formatted; the components only lay them out.

export interface AssetFigure {
  key: 'value' | 'result' | 'invested' | 'weight'
  label: string
  value: string
  /** The result as a share of what went in, «+16,4 %». */
  note?: string
  tone: Tone
}

/** The account month by month: what it is worth against what went in (dashed). */
export interface AccountChart extends LabelledLineChart {
  /** What had gone in at each point, written out. */
  invested: string[]
}

export interface AssetFact {
  label: string
  value: string
  note: string
  tone: Tone
}

/** One position of the account: an instrument and what is held of it. */
export interface PositionLine {
  instrumentId: string
  symbol: string
  /** «2», units held. */
  units: string
  /** The average buy price, or «—» without buys. */
  averagePrice: string
  value: string
  invested: string
  /** «+160,00 €». */
  gain: string
  /** «+4,0 %». */
  ret: string
  tone: Tone
  weight: string
  /** Share of the account's positions, 0–100, for the weight bar. */
  weightPct: number
  /** The value is an estimate: the instrument has no quote. */
  estimated: boolean
  /** Its price is in another currency: the original amount and the rate. */
  conversion: ConversionLine | null
  /** Month by month value of the position; null while it is not known or has no two points. */
  evolution: PositionEvolutionLine | null
}

/** The monthly evolution of a position, drawn as a line in the sparkline's box. */
export interface PositionEvolutionLine {
  /** `d` of the line. */
  path: string
  /** «Evolución de BTC: de 1.900,00 € en ene a 10.000,00 € en mar». */
  label: string
  /** The line is a share of the account's value: the instrument has no quote history. */
  approximate: boolean
}

/** What the account holds with no instrument: movements without units and the opening balance. */
export interface UninstrumentedLine {
  value: string
  invested: string
  /** «−20,00 €». */
  gain: string
  /** «−10,0 %». */
  ret: string
  tone: Tone
}

export interface AssetDetail {
  id: string
  name: string
  /** What the account holds, by value. */
  positions: PositionLine[]
  /**
   * The position, when it is all the account holds: its figures are the
   * account's own, so the detail gives them once and lists no positions.
   */
  only: PositionLine | null
  /** The «Sin instrumento» row of the positions; null when it is negligible. */
  uninstrumented: UninstrumentedLine | null
  /** Some position has no quote: its value is its share of the account's. */
  unpricedNote: string | null
  figures: AssetFigure[]
  chart: AccountChart
  facts: AssetFact[]
  /** The units held, «15» and «títulos»; null for an asset without units. */
  units: { count: string; word: string } | null
  /** «Tu posición» on the mobile frame. */
  position: AssetFact[]
  count: string
  years: AssetYear[]
  /** What Comprar / Vender start with: the symbol, and the category, broker and currency of the last movement. */
  entry: Omit<InvestmentEntryPreset, 'side'>
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']

/** The asset's movements, newest first. */
function assetMovements(state: State, position: InvestmentAccount): Transaction[] {
  const investmentAccounts = accountsOfKind(state.accounts, 'investment')
  const asset = investmentAccounts.find((candidate) => candidate.id === position.id)
  if (!asset) return []
  return newestFirst(
    state.transactions.filter(
      (tx) => isTrade(tx.type) && movementBelongsToInvestmentAsset(tx, asset),
    ),
  )
}

/**
 * The evolution of the account over the year, one point per month close after
 * the opening one. It starts with the account's first money, so the months
 * before it don't flatten the rest. An account can hold several instruments,
 * whose prices share no scale (#570): what adds up is their value.
 */
function accountChart(
  { name, evolution }: InvestmentAccount,
  year: number,
  currency: string,
): AccountChart {
  const funded = evolution.findIndex((point) => point.value !== 0 || point.invested !== 0)
  const start = Math.min(Math.max(funded, 0), evolution.length - 2)
  const shown = evolution.slice(start)
  const geometry = buildLineChart(
    shown.map((point) => point.value),
    shown.map((point) => point.invested),
  )
  const invested = shown.map((point) => formatMoney(point.invested, currency))
  const readings = shown.map((point, index) => {
    const month = start + index
    return {
      name: month ? `${MONTHS[month - 1]} ${year}` : `Inicio de ${year}`,
      value: formatMoney(point.value, currency),
      note: `has puesto ${invested[index]}`,
    }
  })
  return {
    ...geometry,
    labels: shown.map((_, index) => (start + index ? MONTHS[start + index - 1] : 'inicio')),
    tickLabels: formatAxisMoney(
      geometry.ticks.map((tick) => tick.value),
      currency,
    ),
    readings,
    invested,
    label: `Evolución de ${name}: lo que vale frente a lo que has puesto`,
  }
}

function assetFacts(
  average: number | null,
  movements: readonly Transaction[],
  only: PositionLine | null,
  currency: string,
): AssetFact[] {
  const operations = movements.filter(isOperation)
  const buys = operations.filter((tx) => tx.side !== 'sell')
  const fees = movements.reduce((sum, tx) => sum + convertedFee(tx), 0)
  const facts: AssetFact[] = []
  const fact = (label: string, value: string, note = '', tone: Tone = 'neutral') =>
    facts.push({ label, value, note, tone })

  if (only) fact('Títulos', only.units)
  if (average !== null) fact('Precio medio de compra', formatAveragePrice(average, currency))
  const firstBuy = buys.at(-1)
  if (firstBuy) fact('Primera compra', formatShortDate(firstBuy.date))
  fact('Comisiones pagadas', formatMoney(round2(fees), currency))
  return facts
}

/** The units of an account that holds one instrument; with several there is no single count. */
function unitsHeld(single: AccountPosition | null): AssetDetail['units'] {
  return single
    ? { count: formatHeldUnits(single.units), word: single.units === 1 ? 'título' : 'títulos' }
    : null
}

function evolutionLine(
  evolution: PositionEvolution | undefined,
  currency: string,
): PositionEvolutionLine | null {
  if (!evolution) return null
  const { values } = evolution
  const start = values.findIndex((value) => value > 0)
  if (start < 0 || values.length < 2) return null
  const month = (index: number) => (index === 0 ? 'dic' : MONTHS[index - 1])
  const last = values.length - 1
  const approximate = !evolution.priced
  return {
    path: sparkPath(values),
    approximate,
    label: `Evolución${approximate ? ' aproximada' : ''} de ${evolution.symbol}: de ${formatMoney(values[start], currency)} en ${month(start)} a ${formatMoney(values[last], currency)} en ${month(last)}`,
  }
}

function positionLine(
  position: AccountPosition,
  evolution: PositionEvolution[],
  currency: string,
): PositionLine {
  return {
    instrumentId: position.instrumentId,
    symbol: position.symbol,
    units: formatHeldUnits(position.units),
    averagePrice:
      position.averagePrice === null ? '—' : formatAveragePrice(position.averagePrice, currency),
    value: formatMoney(position.value, currency),
    invested: formatMoney(position.invested, currency),
    ...resultFigures(position, currency),
    weight: formatPercent(position.weight, { digits: 1 }),
    weightPct: position.weight,
    estimated: !position.priced && !position.conversion,
    conversion: conversionLine(position),
    evolution: evolutionLine(
      evolution.find((item) => item.instrumentId === position.instrumentId),
      currency,
    ),
  }
}

function uninstrumentedLine(
  holding: UninstrumentedHolding | undefined,
  currency: string,
): UninstrumentedLine | null {
  if (!holding) return null
  const gain = round2(holding.value - holding.invested)
  return {
    value: formatMoney(holding.value, currency),
    invested: formatMoney(holding.invested, currency),
    ...resultFigures(
      {
        gain,
        invested: holding.invested,
        returnPct: returnPercent(gain, holding.invested),
      },
      currency,
    ),
  }
}

/**
 * With one instrument the chart over these rows shows its price, so they say
 * what the account is worth; otherwise the chart's own figure already does.
 */
function assetPosition(
  position: InvestmentAccount,
  single: AccountPosition | null,
  only: PositionLine | null,
  worth: string,
  currency: string,
): AssetFact[] {
  const { ret, tone } = resultFigures(position, currency)
  const rows: AssetFact[] = []
  const row = (label: string, value: string, note = '', tone: Tone = 'neutral') =>
    rows.push({ label, value, note, tone })

  if (single) row(worth, formatMoney(position.value, currency))
  row('Resultado', formatSignedMoney(position.gain, currency), ret, tone)
  row('Has puesto', formatMoney(position.invested, currency))
  row('Peso en la cartera', formatPercent(position.weight, { digits: 1 }))
  if (only) row('Títulos', only.units)
  if (single?.averagePrice != null)
    row('Precio medio', formatAveragePrice(single.averagePrice, currency))
  return rows
}

/**
 * What an asset's detail shows. Null when the position is no longer in the
 * portfolio.
 */
export function assetDetail(
  state: State,
  vm: InvestmentDashboardViewModel,
  positionId: string,
  { evolution = [], latest = true }: { evolution?: PositionEvolution[]; latest?: boolean } = {},
): AssetDetail | null {
  const position = vm.accounts.find((candidate) => candidate.id === positionId)
  if (!position) return null
  const positions = vm.positions.filter((held) => held.accountId === position.id)
  const single = positions.length === 1 ? positions[0] : null
  const average = single?.averagePrice ?? null
  const movements = assetMovements(state, position)
  const { currency } = vm
  const worth = valueLabel(vm.asOf, latest)
  const result = resultFigures(position, currency)
  const operationCount = movements.length
  const last = movements.find(isOperation) ?? movements[0]
  const lines = positions.map((held) => positionLine(held, evolution, currency))
  const uninstrumented = uninstrumentedLine(
    vm.uninstrumented.find((holding) => holding.accountId === position.id),
    currency,
  )
  const only = lines.length === 1 && !uninstrumented ? lines[0] : null

  return {
    id: position.id,
    name: position.name,
    positions: lines,
    only,
    uninstrumented,
    unpricedNote: positions.some((held) => !held.priced) ? UNPRICED_NOTE : null,
    figures: [
      {
        key: 'value',
        label: worth,
        value: formatMoney(position.value, currency),
        tone: 'neutral',
      },
      {
        key: 'result',
        label: 'Resultado',
        value: formatSignedMoney(position.gain, currency),
        note: result.ret,
        tone: result.tone,
      },
      {
        key: 'invested',
        label: 'Has puesto',
        value: formatMoney(position.invested, currency),
        tone: 'neutral',
      },
      {
        key: 'weight',
        label: 'Peso en la cartera',
        value: formatPercent(position.weight, { digits: 1 }),
        tone: 'neutral',
      },
    ],
    chart: accountChart(position, state.year, currency),
    facts: assetFacts(average, movements, only, currency),
    units: unitsHeld(single),
    position: assetPosition(position, single, only, worth, currency),
    count: `${operationCount} ${operationCount === 1 ? 'operación' : 'operaciones'}`,
    entry: {
      ...(last?.symbol
        ? { symbol: last.symbol, instrumentId: last.instrumentId }
        : { symbol: single?.symbol ?? '', instrumentId: single?.instrumentId }),
      ...operationDefaults(state, position, last),
    },
    years: groupByYear(movements, currency),
  }
}
