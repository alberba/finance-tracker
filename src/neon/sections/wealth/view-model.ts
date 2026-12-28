import type { SnapshotCommitEdit, SnapshotField } from '../../../composables/useSnapshotEdit'
import type { CloseProposal, CloseReason } from '../../../domain/investment/positions'
import { openingBeforeLabel } from '../../entry/entry-types'
import {
  GROUP_SIGN,
  snapshotKey,
  type SnapshotGroupViewModel,
  type SnapshotRowViewModel,
  type WealthViewModel,
} from '../../../domain/wealth/view-model'
import {
  formatMoney,
  formatMonthName,
  formatMonthOfYear,
  formatMonthYear,
  formatNumber,
  formatWholeAmount,
  formatPercent,
  formatSignedMoney,
} from '../../../lib/format'
import { atMonth, type Month } from '../../../lib/month'
import { round2 } from '../../../lib/number'
import type { AccountKind } from '../../../scripts/types'

// Patrimonio (artboard «Patrimonio · 2560 px», #435): the
// cover (balance equation, month close, how it went, where it is, what you
// have), the detail of one account and «Balance por meses», where a month is
// closed. Pure functions over the shared wealth view-model; a month's values
// are those of `history`, whose debt reads negative.

export interface MonthTotals {
  cash: number
  investment: number
  /** The debt, as a positive amount. */
  liability: number
  net: number
}

/** The group names. */
export const GROUP_TITLE: Record<AccountKind, string> = {
  cash: 'Efectivo',
  investment: 'Inversión',
  liability: 'Pasivos',
}

function share(part: number, whole: number): string {
  return whole > 0 && part > 0 ? formatPercent((part / whole) * 100, { digits: 0 }) : '—'
}

function column(view: WealthViewModel, month: Month): number {
  return view.history.months.indexOf(month)
}

function groupValue(view: WealthViewModel, kind: AccountKind, month: Month): number {
  const row = view.history.rows.find((entry) => entry.kind === 'group' && entry.group === kind)
  const index = column(view, month)
  return row && index >= 0 ? row.values[index] : 0
}

/** Cash plus investment minus debt, at the end of `month`. */
export function monthTotals(view: WealthViewModel, month: Month): MonthTotals {
  const cash = groupValue(view, 'cash', month)
  const investment = groupValue(view, 'investment', month)
  const liability = round2(-groupValue(view, 'liability', month))
  return { cash, investment, liability, net: round2(cash + investment - liability) }
}

/** A month is closed once it stores a balance: «Marzo cerrado», «Abril sin cerrar». */
export function closeStatus(
  view: WealthViewModel,
  month: Month,
  name = formatMonthName(month),
): { closed: boolean; coming: boolean; text: string } {
  const { saved: closed, reached } = atMonth(view.months, month)
  const coming = !closed && !reached
  const state = closed ? 'cerrado' : coming ? 'aún no ha llegado' : 'sin cerrar'
  return { closed, coming, text: `${name} ${state}` }
}

export interface EvolutionPoint {
  month: Month
  value: number
  open: boolean
  monthChange: number | null
  yearChange: number
}

/** Changes are based on the year's history, even when the chart shows only six months. */
export function evolution(view: WealthViewModel): EvolutionPoint[] {
  const values = view.history.months.map((month) => monthTotals(view, month).net)
  return view.history.months.map((month, index) => ({
    month,
    value: values[index],
    open: !atMonth(view.months, month).saved,
    monthChange: index === 0 ? null : round2(values[index] - values[index - 1]),
    yearChange: round2(values[index] - values[0]),
  }))
}

export type MixTone = 'lilac' | 'lilac2' | 'lilac3' | 'peach'

export interface MixSegment {
  name: string
  /** «55 %». */
  pct: string
  /** Its weight, for the width of its piece of the bar. */
  weight: number
  tone: MixTone
}

const MIX_TONES: MixTone[] = ['lilac', 'lilac2', 'lilac3', 'peach']
const MIX_SHOWN = 3

/** «Dónde está»: what each asset weighs in the total, the three biggest and the rest. */
export function composition(
  view: WealthViewModel,
  month: Month,
): { segments: MixSegment[]; label: string } {
  const index = column(view, month)
  const assets = view.history.rows
    .filter((row) => row.kind === 'item' && row.group !== 'liability')
    .map((row) => ({ name: row.label, value: row.values[index] ?? 0 }))
    .filter((asset) => asset.value > 0)
    .sort((a, b) => b.value - a.value)
  const total = round2(assets.reduce((sum, asset) => sum + asset.value, 0))
  if (!assets.length) return { segments: [], label: '' }

  const head = assets.length > MIX_SHOWN + 1 ? assets.slice(0, MIX_SHOWN) : assets
  const rest = assets.slice(head.length)
  const parts = head.map(({ name, value }) => ({ name, value }))
  if (rest.length) {
    parts.push({
      name: 'Resto',
      value: round2(rest.reduce((sum, asset) => sum + asset.value, 0)),
    })
  }
  const segments = parts.map((part, i) => ({
    name: part.name,
    pct: share(part.value, total),
    weight: total > 0 ? part.value / total : 0,
    tone: MIX_TONES[i],
  }))
  return {
    segments,
    label: `Reparto de los activos: ${segments.map((s) => `${s.name} ${s.pct}`).join(', ')}`,
  }
}

export interface HoldingRow {
  id: string
  kind: AccountKind
  name: string
  /** «Apuntado en marzo», when its balance was written down. */
  note: string | null
  value: string
  /** The figure behind `value`; debt reads negative. */
  amount: number
  /** Nothing in it: the figure goes muted. */
  empty: boolean
}

export interface HoldingGroup {
  kind: AccountKind
  title: string
  /** The group total; debt reads negative. */
  total: string
  /** When the quotes of its accounts at market were taken. */
  note: string | null
  rows: HoldingRow[]
}

/** Where the balance of an account at the month of its view comes from. */
function originOf({ quoted, snapshot }: SnapshotRowViewModel, monthName: string): string {
  if (quoted) return 'A precio de mercado'
  if (snapshot === null) return 'Calculado con tus movimientos'
  return `Apuntado en ${monthName.toLowerCase()}`
}

/**
 * «Lo que tienes»: each group with its accounts at the month of `view`.
 * `quotesNote` says when the quotes were taken, for the group with accounts at market.
 */
export function holdings(
  view: WealthViewModel,
  month: Month,
  quotesNote = 'con su última cotización',
  monthName = formatMonthName(month),
): HoldingGroup[] {
  const index = column(view, month)
  return view.groups.map((group) => {
    const values = group.rows.map(({ id }) => {
      const key = snapshotKey(group.kind, id)
      return view.history.rows.find((row) => row.key === key)?.values[index] ?? 0
    })
    return {
      kind: group.kind,
      title: GROUP_TITLE[group.kind],
      total: formatMoney(groupValue(view, group.kind, month), view.currency),
      note: group.rows.some((row) => row.quoted)
        ? `${quotesNote.charAt(0).toUpperCase()}${quotesNote.slice(1)}`
        : null,
      rows: group.rows.map((row, i) => ({
        id: row.id,
        kind: group.kind,
        name: row.name,
        note: row.snapshot !== null && !row.quoted ? originOf(row, monthName) : null,
        value: formatMoney(values[i], view.currency),
        amount: values[i],
        empty: values[i] === 0,
      })),
    }
  })
}

export type FigureTone = 'gain' | 'loss' | 'muted' | 'plain'

export interface AccountDetail {
  name: string
  /** «Efectivo», over the name. */
  group: string
  value: string
  /** Against the month before; null in the first month. */
  delta: { text: string; note: string; tone: FigureTone } | null
  bars: { month: Month; label: string; aria: string; height: number; selected: boolean }[]
  tiles: { label: string; value: string; tone: FigureTone }[]
  /** «Calculado con tus movimientos»; null in a month other than the cover's. */
  origin: string | null
}

const BAR_FLOOR = 20

function figureTone(value: number): FigureTone {
  return value > 0 ? 'gain' : value < 0 ? 'loss' : 'muted'
}

/** One account, asset or debt month by month, read at `month`. */
export function accountDetail(
  view: WealthViewModel,
  kind: AccountKind,
  id: string,
  month: Month,
  now: Date,
): AccountDetail | null {
  const row = view.history.rows.find((entry) => entry.key === snapshotKey(kind, id))
  const entity = view.groups.find((group) => group.kind === kind)?.rows.find((r) => r.id === id)
  const index = column(view, month)
  if (!row || !entity || index < 0) return null

  const values = row.values
  const current = values[index]
  const previous = index > 0 ? values[index - 1] : null
  const low = Math.min(...values)
  const high = Math.max(...values)
  const assets = monthTotals(view, month)
  const first = values[0]
  const nameOf = (entry: Month) => formatMonthOfYear(entry, view.year, now)
  const firstName = formatMonthName(view.history.months[0]).toLowerCase()
  const change = first > 0 && index > 0 ? ((current - first) / first) * 100 : null

  return {
    name: row.label,
    group: GROUP_TITLE[kind],
    value: formatMoney(current, view.currency),
    delta:
      previous === null
        ? null
        : {
            text:
              current === previous
                ? 'Sin cambios'
                : formatSignedMoney(current - previous, view.currency),
            note: `desde ${nameOf(view.history.months[index - 1]).toLowerCase()}`,
            tone: figureTone(round2(current - previous)),
          },
    bars: view.history.months.map((entry, i) => ({
      month: entry,
      label: formatMonthName(entry).slice(0, 3),
      aria: `${formatMonthName(entry)}: ${formatMoney(values[i], view.currency)}`,
      height:
        high > low
          ? Math.round(BAR_FLOOR + ((values[i] - low) / (high - low)) * (100 - BAR_FLOOR))
          : 60,
      selected: entry === month,
    })),
    tiles: [
      {
        label: 'Del patrimonio',
        value: kind === 'liability' ? '—' : share(current, assets.cash + assets.investment),
        tone: 'plain',
      },
      {
        label: `De ${GROUP_TITLE[kind].toLowerCase()}`,
        value: share(Math.abs(current), Math.abs(groupValue(view, kind, month))),
        tone: 'plain',
      },
      {
        label: `Desde ${firstName}`,
        value: change === null ? '—' : formatPercent(change, { digits: 1, signed: true }),
        tone: change === null ? 'plain' : figureTone(round2(change)),
      },
      {
        label: 'Saldo inicial',
        value: formatMoney(GROUP_SIGN[kind] * entity.opening, view.currency),
        tone: 'plain',
      },
    ],
    origin: month === coverMonth(view) ? originOf(entity, nameOf(month)) : null,
  }
}

export interface LedgerRow {
  id: string
  kind: AccountKind
  name: string
  /** The month before, as it was kept; «—» in January without the year before. */
  prev: string
  /** The calculated balance, the hint of an empty field. */
  placeholder: string
  aria: string
}

/** The fields of «Cerrar {mes}», group by group. */
export function ledgerGroups(
  view: WealthViewModel,
  month: Month,
  name = formatMonthName(month),
  lastYear: WealthViewModel | null = null,
): { kind: AccountKind; title: string; rows: LedgerRow[] }[] {
  const source = month === 1 ? lastYear : view
  const index = month === 1 ? 11 : column(view, month) - 1
  return view.groups.map((group) => ({
    kind: group.kind,
    title: GROUP_TITLE[group.kind],
    rows: group.rows.map((row) => {
      const history = source?.history.rows.find((r) => r.key === snapshotKey(group.kind, row.id))
      const before = history?.values[index]
      return {
        id: row.id,
        kind: group.kind,
        name: row.name,
        prev:
          before === undefined ? '—' : formatMoney(GROUP_SIGN[group.kind] * before, view.currency),
        placeholder: formatNumber(row.calculated, 2),
        aria: `Saldo de ${row.name} en ${name.toLowerCase()}`,
      }
    }),
  }))
}

/** How an investment's field was filled, under its name; `pending` is what is left to do. */
export interface CloseNote {
  text: string
  pending: boolean
  /** The field shows a price the user has not touched. */
  filled: boolean
  /** What the account lacks while it is left to do, first the one to solve first. */
  reasons: readonly CloseReason[]
}

export function closeNote(
  {
    status,
    loading,
    reasons,
  }: Pick<CloseProposal, 'status' | 'reasons'> & {
    loading: boolean
  },
  field: SnapshotField | undefined,
): CloseNote {
  const settled = (text: string, filled = false): CloseNote => ({
    text,
    pending: false,
    filled,
    reasons: [],
  })
  if (field?.typed && field.parsed !== null && !field.invalid) {
    return settled('Escrito a mano')
  }
  if (loading) return settled('Buscando precio…')
  const cleared = field?.typed ?? false
  if (!cleared && status === 'priced') return settled('A precio de mercado', true)
  if (!cleared && status === 'empty') return settled('Sin posiciones', true)
  return {
    text: !cleared && status === 'partial' ? 'Por revisar' : 'Pendiente',
    pending: true,
    filled: false,
    reasons,
  }
}

/** What an account lacks to close at market, in a few words. */
export function closeReasonText(reason: CloseReason): string {
  switch (reason.kind) {
    case 'missing-opening':
      return `Faltan títulos anteriores a ${openingBeforeLabel(reason.before)}`
    case 'missing-units':
      return movementsWithoutUnits(reason)
    case 'missing-instrument':
      return `${counted(reason.movementIds.length, 'operación', 'operaciones')} sin valor asignado`
    case 'no-price-source':
      return `${reason.symbol} no tiene fuente de precio`
    case 'split':
      return `${reason.symbol} tuvo un split: revisa el valor`
    case 'unconfirmed-price':
      return `Precio de ${reason.symbol} sin confirmar`
    case 'untitled-balance':
      return 'Parte del saldo no tiene títulos'
  }
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function movementsWithoutUnits({
  movementIds,
  onlyPurchases,
}: Extract<CloseReason, { kind: 'missing-units' }>): string {
  const [one, many] = onlyPurchases ? ['compra', 'compras'] : ['operación', 'operaciones']
  return `${counted(movementIds.length, one, many)} sin títulos`
}

/**
 * The button and the line next to it at the foot of «Cerrar {mes}». A closed
 * month with nothing changed has no button.
 */
export function closeAction({
  month,
  name = formatMonthName(month),
  closed,
  coming = false,
  changes,
  invalid,
  pending = 0,
  loading = false,
}: {
  month: Month
  name?: string
  closed: boolean
  /** The month is still to come: there is nothing to close yet. */
  coming?: boolean
  changes: number
  invalid: boolean
  /** Investments still to be written down by hand. */
  pending?: number
  /** Prices are on their way. */
  loading?: boolean
}): { label: string | null; text: string; locked: boolean } {
  if (coming) return { label: null, text: 'Podrás cerrarlo cuando llegue', locked: false }
  const edited = `${changes} ${changes === 1 ? 'saldo editado' : 'saldos editados'}`
  const label = closed ? (changes ? 'Guardar cambios' : null) : `Cerrar ${name.toLowerCase()}`
  let text = closed
    ? changes
      ? `${edited}, sin guardar`
      : 'Cerrado con los saldos guardados'
    : changes
      ? `${edited}, sin cerrar`
      : 'Se cierra con los saldos que ves'
  if (!closed && (loading || pending)) {
    const left = loading
      ? 'buscando precios…'
      : `${pending} ${pending === 1 ? 'inversión pendiente' : 'inversiones pendientes'}`
    text = changes ? `${edited}, ${left}` : left.charAt(0).toUpperCase() + left.slice(1)
  }
  if (invalid) text = `Corrige los saldos no válidos para ${closed ? 'guardar' : 'cerrar el mes'}.`
  return { label, text, locked: !closed && loading }
}

/**
 * Closing a month stores a balance for every row: what was typed, or the
 * calculated balance where the field was left empty. Null while a field is
 * not a number.
 */
export function closingEdits(
  groups: SnapshotGroupViewModel[],
  field: (kind: AccountKind, id: string) => SnapshotField | undefined,
): SnapshotCommitEdit[] | null {
  const edits: SnapshotCommitEdit[] = []
  for (const group of groups) {
    for (const row of group.rows) {
      const current = field(group.kind, row.id)
      if (current?.invalid) return null
      const filled = row.snapshot === null && !current?.edited && !current?.typed
      edits.push({
        id: row.id,
        value: current?.effective ?? row.calculated,
        ...(filled ? { filled } : {}),
      })
    }
  }
  return edits
}

export interface MonthTableRow {
  key: string
  kind: 'group' | 'item' | 'total'
  group?: AccountKind
  label: string
  cells: { text: string; tone: FigureTone }[]
}

export interface TableMonth {
  year: number
  month: Month
  /** «Diciembre 2026» in another year. */
  name: string
  short: string
  closed: boolean
  aria: string
}

function tableMonth(view: WealthViewModel, month: Month, name: string, short: string): TableMonth {
  const { saved: closed } = atMonth(view.months, month)
  const aria = `${name}, ${closed ? 'cerrado' : 'sin cerrar'}`
  return { year: view.year, month, name, short, closed, aria }
}

const FLAG_AMOUNT = 300
const FLAG_SHARE = 0.1

/**
 * «Balance por meses»: every account at the close of each month, in whole
 * euros. Color only for what stands out: a closed month that moves more than
 * 10 % and 300 € from the closed month before. An open month reads muted.
 * `lastYear`, the year before, puts its December first.
 */
export function monthTable(
  view: WealthViewModel,
  lastYear: WealthViewModel | null = null,
): { months: TableMonth[]; rows: MonthTableRow[] } {
  const months = view.history.months.map((month) => {
    const name = formatMonthName(month)
    return tableMonth(view, month, name, name.slice(0, 3))
  })
  if (lastYear) {
    const { year } = lastYear
    months.unshift(tableMonth(lastYear, 12, formatMonthYear(12, year), `Dic ${year}`))
  }
  const closed = months.map((entry) => entry.closed)
  const series = view.history.rows.map((row) => {
    const december = lastYear?.history.rows.find(({ key }) => key === row.key)
    return { ...row, values: [...(december?.values.slice(-1) ?? []), ...row.values] }
  })
  const rows = series.map((row) => ({
    key: row.key,
    kind: row.kind,
    group: row.group,
    label:
      row.kind === 'group' && row.group
        ? GROUP_TITLE[row.group]
        : row.kind === 'total'
          ? 'Patrimonio neto'
          : row.label,
    cells: row.values.map((value, i) => {
      let tone: FigureTone = closed[i] ? 'plain' : 'muted'
      if (i > 0 && closed[i] && closed[i - 1]) {
        const before = row.values[i - 1]
        const moved = value - before
        if (Math.abs(moved) >= FLAG_AMOUNT && Math.abs(moved) >= Math.abs(before) * FLAG_SHARE) {
          tone = moved > 0 ? 'gain' : 'loss'
        }
      }
      return { text: formatWholeAmount(value), tone }
    }),
  }))
  return { months, rows }
}

/** The month the cover talks about: the last one of the year reached so far. */
export function coverMonth(view: WealthViewModel): Month {
  return view.history.months[view.history.months.length - 1] ?? 1
}

/** «Octubre está sin cerrar» and how to close it, or where to look once closed. */
export function closeCard(
  view: WealthViewModel,
  month: Month,
  name = formatMonthName(month),
): { title: string; note: string; action: string } {
  const lower = name.toLowerCase()
  const { closed, coming } = closeStatus(view, month)
  if (coming) {
    return {
      title: `${name} aún no ha llegado`,
      note: 'Podrás cerrarlo cuando llegue.',
      action: 'Ver balance por meses',
    }
  }
  return closed
    ? {
        title: `${name} está cerrado`,
        note: `Los saldos de ${lower} ya están apuntados. Puedes corregirlos o ver los meses anteriores.`,
        action: 'Ver balance por meses',
      }
    : {
        title: `${name} está sin cerrar`,
        note: 'Apunta el saldo real de cada cuenta a fin de mes para que el balance cuadre.',
        action: `Cerrar ${lower}`,
      }
}
