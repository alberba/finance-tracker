import type { MovementSet } from '../../../composables/useMovementSetRequest'
import {
  carriesDestination,
  isSpending,
  isTrade,
  isTransfer,
  movementTypeOptions,
} from '../../../domain/transactions/movement-types'
import {
  movementAmounts,
  priceCurrencyOf,
  type CurrencyAmount,
} from '../../../domain/investment/operation-exchange'
import {
  previousMonthPeriod,
  type MonthlyReportPeriod,
} from '../../../domain/monthly-report/period'
import type { MonthlyReportExtraFilters } from '../../../domain/monthly-report/view-model'
import {
  accountingYear,
  inPeriod,
  signedAmount,
  type MonthGroup,
} from '../../../domain/transactions/registry'
import { latestFirst } from '../../../domain/transactions/order'
import {
  formatDayMonth,
  formatDecimal,
  formatExchangeRate,
  formatLongDate,
  formatMoney,
  formatMonthName,
  formatMonthOfYear,
  formatMonthYear,
  formatPercent,
  formatShortDate,
  formatSignedMoney,
  formatStamp,
  formatUnitPrice,
} from '../../../lib/format'
import { isProviderGoverned } from '../../../domain/transactions/provenance'
import { providerDisplayName } from '../../providers'
import { ALL_MONTHS, type Month } from '../../../lib/month'
import { parseMoneyInput, round2 } from '../../../lib/number'
import {
  categoryById,
  categoryNameOf as resolveCategoryName,
} from '../../../domain/categories/categories'
import {
  TRANSACTION_TYPES,
  type Category,
  type Instrument,
  type InvestmentSide,
  type PendingMovement,
  type RecurringRule,
  type Transaction,
  type TransactionType,
} from '../../../domain/model'

// What Movimientos registry shows (artboard «Movimientos · 2560 px»):
// the ledger by month and day, the filter summary in the aside and the detail
// of one movement. Pure functions over the shared domain; the section only
// wires them to the stores.

/** Filters of «Más filtros» beyond type and account. Empty means no filter. */
export interface ExtraFilters {
  /** One exact day, ISO. */
  date: string
  /** Lowest and highest amount, as typed («12,50»). */
  min: string
  max: string
  /** One category, picked from the summary's split: an id, `null` for «Sin categoría», absent for none. */
  categoryId?: string | null
  /** Only these movements, asked for from another section, and what they are. */
  only?: MovementSet
}

export const NO_EXTRA_FILTERS: ExtraFilters = { date: '', min: '', max: '' }

function categoryNameOfKey(key: string, categories: readonly Category[]): string {
  return resolveCategoryName(categories, key || null)
}

/** A movement's category as the split names it. */
export function categoryName(tx: Transaction, categories: readonly Category[] = []): string {
  return resolveCategoryName(categories, tx.categoryId)
}

function amountBound(text: string): number | null {
  if (!text.trim()) return null
  const value = parseMoneyInput(text)
  return Number.isFinite(value) ? value : null
}

/** Whether a movement passes the exact day, the amount range and the category. */
export function extraMatcher(extra: ExtraFilters): (tx: Transaction) => boolean {
  const min = amountBound(extra.min)
  const max = amountBound(extra.max)
  return (tx) => {
    const amount = Math.abs(Number(tx.amount) || 0)
    if (extra.date && tx.date !== extra.date) return false
    if (min !== null && amount < min) return false
    if (max !== null && amount > max) return false
    if (extra.categoryId !== undefined && tx.categoryId !== extra.categoryId) return false
    if (extra.only && !extra.only.ids.includes(tx.id)) return false
    return true
  }
}

/** Month groups narrowed by the extra filters, dropping the months left empty. */
export function narrowMonthGroups(groups: MonthGroup[], extra: ExtraFilters): MonthGroup[] {
  const matches = extraMatcher(extra)
  return groups.flatMap((group) => {
    const rows = group.rows.filter(matches)
    if (!rows.length) return []
    if (rows.length === group.rows.length) return [group]
    const net = round2(rows.reduce((sum, tx) => sum + signedAmount(tx), 0))
    return [{ ...group, rows, count: rows.length, net }]
  })
}

/** What the «Importe» chip says: the range typed, or «Cualquiera». */
export function amountFilterLabel(extra: ExtraFilters, currency = 'EUR'): string {
  const min = amountBound(extra.min)
  const max = amountBound(extra.max)
  if (min !== null && max !== null)
    return `${formatMoney(min, currency)} – ${formatMoney(max, currency)}`
  if (min !== null) return `desde ${formatMoney(min, currency)}`
  if (max !== null) return `hasta ${formatMoney(max, currency)}`
  return 'Cualquiera'
}

/**
 * The extra filters as the report takes them. The exact day stays out: the report has its own
 * period.
 */
export function reportExtraFilters(
  extra: ExtraFilters,
  categories: readonly Category[],
  currency = 'EUR',
): MonthlyReportExtraFilters {
  const described: string[] = []
  if (amountBound(extra.min) !== null || amountBound(extra.max) !== null)
    described.push(`Importe: ${amountFilterLabel(extra, currency)}`)
  if (extra.categoryId !== undefined)
    described.push(`Categoría: ${resolveCategoryName(categories, extra.categoryId)}`)
  if (extra.only) described.push(extra.only.label)
  return { matches: extraMatcher({ ...extra, date: '' }), described }
}

/**
 * The period the report opens with: the previous month or, for the movements asked for alone,
 * which show whatever their month, the days they span.
 */
export function reportPeriod(
  { only }: ExtraFilters,
  transactions: readonly Transaction[],
  today: string,
): MonthlyReportPeriod {
  const dates = transactions
    .filter(({ id, date }) => only?.ids.includes(id) && date <= today)
    .map(({ date }) => date)
    .toSorted()
  return dates.length ? { from: dates[0], to: dates.at(-1)! } : previousMonthPeriod(today)
}

export function hasExtraFilters(extra: ExtraFilters): boolean {
  return Boolean(
    extra.date ||
    extra.min.trim() ||
    extra.max.trim() ||
    extra.categoryId !== undefined ||
    extra.only,
  )
}

/** The type chips: one type at a time, none chosen means every type. */
export const TYPE_CHIPS = movementTypeOptions({
  expense: 'Gastos',
  income: 'Ingresos',
  saving: 'Ahorros',
  investment: 'Inversión',
})

/** The single type the chips narrow to, or null when every type shows. */
export function chosenType(types: string[]): TransactionType | null {
  return types.length === 1 && (TRANSACTION_TYPES as readonly string[]).includes(types[0])
    ? (types[0] as TransactionType)
    : null
}

export const TYPE_LABEL: Record<TransactionType, string> = {
  expense: 'Gasto',
  income: 'Ingreso',
  saving: 'Ahorro',
  investment: 'Inversión',
}

const TYPE_NOUN: Record<TransactionType, string> = {
  expense: 'gastos',
  income: 'ingresos',
  saving: 'ahorros',
  investment: 'inversión',
}

/** How a figure is painted: income in gain, investment in lilac, the rest in text. */
export type AmountTone = 'gain' | 'lilac' | 'text'

const AMOUNT_TONE: Record<TransactionType, AmountTone> = {
  income: 'gain',
  expense: 'text',
  saving: 'text',
  investment: 'lilac',
}

export function amountTone(type: TransactionType): AmountTone {
  return AMOUNT_TONE[type]
}

function amountText(type: TransactionType, { amount, currency }: CurrencyAmount): string {
  if (isTransfer(type)) return formatMoney(Math.abs(amount), currency)
  return formatSignedMoney(signedAmount({ type, amount }), currency)
}

/**
 * A movement's amount as read: signed by its effect, plain for a saving, and
 * in the currency its operation was saved to be read in.
 */
function movementAmount(tx: Transaction, currency = 'EUR'): string {
  return amountText(tx.type, movementAmounts(tx, currency).main)
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

const LIST = new Intl.ListFormat('es')

function shiftDay(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** «Hoy», «Ayer» or «5 oct»: the heading of a day in the ledger. */
export function dayLabel(date: string, today: string): string {
  if (date === today) return 'Hoy'
  if (date === shiftDay(today, -1)) return 'Ayer'
  return formatDayMonth(date)
}

export interface LedgerRowView {
  id: string
  description: string
  /** The account, under the description. */
  meta: string
  category: string
  type: TransactionType
  amount: string
  tone: AmountTone
  /** Accessible name of the row's button: what, when and how much. */
  label: string
  /** Visible provider name resolved from the provider registry. */
  providerName: string | null
  /** Confirmed recurring occurrence linked to this movement. */
  recurring: boolean
}

export interface LedgerDayView {
  date: string
  label: string
  /** The day's net, the figure alone («−112,77 €»); empty when its only movement already says it. */
  net: string
  rows: LedgerRowView[]
}

export interface LedgerMonthView {
  /** «2026-3»: the ledger can hold the same month of two years. */
  key: string
  month: Month
  title: string
  net: string
  days: LedgerDayView[]
}

export interface LedgerContext {
  year: number
  today: string
  currency: string
  categories: readonly Category[]
  accountName: (id: string) => string
}

/** One movement as a ledger row. */
export function ledgerRow(tx: Transaction, context: LedgerContext): LedgerRowView {
  const name = categoryName(tx, context.categories)
  const description = tx.description || name
  const amount = movementAmount(tx, context.currency)
  const account =
    isTransfer(tx.type) && tx.destinationAccountId
      ? `${context.accountName(tx.accountId)} → ${context.accountName(tx.destinationAccountId)}`
      : context.accountName(tx.accountId)
  return {
    id: tx.id,
    description,
    meta: account,
    category: name,
    type: tx.type,
    amount,
    tone: amountTone(tx.type),
    label: `${description}, ${dayLabel(tx.date, context.today).toLowerCase()}, ${amount}`,
    providerName: tx.provenance?.provider ? providerDisplayName(tx.provenance.provider) : null,
    recurring: Boolean(tx.provenance?.recurring),
  }
}

export function ledgerMonthKey(year: number, month: Month): string {
  return `${year}-${month}`
}

/** Month groups (already sorted) as ledger months, each split by day in their order. */
export function buildLedgerMonths(groups: MonthGroup[], context: LedgerContext): LedgerMonthView[] {
  return groups.map((group) => {
    const days: LedgerDayView[] = []
    const nets = new Map<string, number>()
    group.rows.forEach((tx) => {
      nets.set(tx.date, (nets.get(tx.date) ?? 0) + signedAmount(tx))
      let day = days.find((candidate) => candidate.date === tx.date)
      if (!day) {
        day = { date: tx.date, label: dayLabel(tx.date, context.today), net: '', rows: [] }
        days.push(day)
      }
      day.rows.push(ledgerRow(tx, context))
    })
    days.forEach((day) => {
      const sum = nets.get(day.date) ?? 0
      const net = formatSignedMoney(sum, context.currency)
      // A single row only needs its net when it says something else: another currency, not the
      // zero of a transfer between own accounts.
      if (day.rows.length > 1 || (sum && day.rows[0].amount !== net)) day.net = net
    })
    return {
      key: ledgerMonthKey(context.year, group.month),
      month: group.month,
      title: formatMonthYear(group.month, context.year),
      net: formatSignedMoney(group.net, context.currency),
      days,
    }
  })
}

/** The button that unfolds the older months: «Ver febrero y anteriores · 12 movimientos». */
export function olderMonthsLabel(hidden: MonthGroup[]): string {
  if (!hidden.length) return ''
  const count = hidden.reduce((sum, group) => sum + group.count, 0)
  return `Ver ${formatMonthName(hidden[0].month).toLowerCase()} y anteriores · ${plural(count, 'movimiento', 'movimientos')}`
}

/** Rows the ledger adds at a time: more at once and the page stops responding. */
export const LEDGER_BATCH = 100

/** How many rows come before a month; none when the ledger does not hold it. */
export function rowsBeforeMonth(months: readonly LedgerMonthView[], key: string): number {
  const index = months.findIndex((month) => month.key === key)
  return index < 0 ? 0 : shownIds(months.slice(0, index)).length
}

/** The first `limit` rows, under their months and days: counts and nets stay those of the whole. */
export function firstRows(months: readonly LedgerMonthView[], limit: number): LedgerMonthView[] {
  const shown: LedgerMonthView[] = []
  let left = limit
  for (const month of months) {
    const days: LedgerDayView[] = []
    for (const day of month.days) {
      if (left <= 0) break
      days.push(day.rows.length > left ? { ...day, rows: day.rows.slice(0, left) } : day)
      left -= day.rows.length
    }
    if (days.length) shown.push({ ...month, days })
  }
  return shown
}

/** The button that shows the next batch: «Ver más · quedan 1734 movimientos». */
export function moreRowsLabel(total: number, limit: number): string {
  const rest = total - limit
  if (rest <= 0) return ''
  return `Ver más · ${rest === 1 ? 'queda' : 'quedan'} ${plural(rest, 'movimiento', 'movimientos')}`
}

export interface FilterSummary {
  label: string
  total: string
  count: string
}

/** What a movement adds to its type's total: a sale takes away from what was invested. */
function amountInType(tx: Transaction): number {
  const amount = Number(tx.amount) || 0
  return isTrade(tx.type) ? amount : Math.abs(amount)
}

/**
 * The aside's figure for the movements of the month that pass the filters:
 * the net when every type shows, the total of the chosen type otherwise.
 */
export function filterSummary(
  rows: Transaction[],
  types: string[],
  currency = 'EUR',
): FilterSummary {
  const type = chosenType(types)
  const all = plural(rows.length, 'movimiento', 'movimientos')
  const count = type ? `${all} · ${TYPE_NOUN[type]}` : all
  if (!type) {
    const net = round2(rows.reduce((sum, tx) => sum + signedAmount(tx), 0))
    return { label: 'Neto del filtro', total: formatSignedMoney(net, currency), count }
  }
  const total = rows.reduce((sum, tx) => sum + amountInType(tx), 0)
  return { label: 'Total filtrado', total: formatMoney(round2(total), currency), count }
}

export interface BreakdownRow {
  categoryId: string | null
  name: string
  /** «2 movimientos», for the row's accessible name. */
  count: string
  amount: string
  /** Of what the categories above zero add up to; empty for the others. */
  share: string
  /** Its part of the strip, 0–100; null when its sales match or outweigh its purchases. */
  width: number | null
}

export interface Breakdown {
  title: string
  rows: BreakdownRow[]
}

const BREAKDOWN_TITLE: Record<TransactionType, string> = {
  expense: 'Gastos por categoría',
  income: 'Ingresos por categoría',
  saving: 'Ahorros por categoría',
  investment: 'Inversión por categoría',
}

/** The month's movements of one type by category, largest first: the chosen type, or expenses. */
export function categoryBreakdown(
  rows: Transaction[],
  types: string[],
  currency = 'EUR',
  categories: readonly Category[] = [],
): Breakdown {
  const type = chosenType(types) ?? 'expense'
  const totals = new Map<string, number>()
  const counts = new Map<string, number>()
  rows.forEach((tx) => {
    if (tx.type !== type) return
    const key = tx.categoryId ?? ''
    totals.set(key, (totals.get(key) ?? 0) + amountInType(tx))
    counts.set(key, (counts.get(key) ?? 0) + 1)
  })
  const total = Array.from(totals.values()).reduce((sum, amount) => sum + Math.max(0, amount), 0)
  return {
    title: BREAKDOWN_TITLE[type],
    rows: Array.from(totals, ([key, amount]) => ({
      categoryId: key || null,
      name: categoryNameOfKey(key, categories),
      amount,
    }))
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, 'es'))
      .map(({ categoryId, name, amount }) => {
        const share = round2(amount) > 0 ? (amount / total) * 100 : null
        return {
          categoryId,
          name,
          count: plural(counts.get(categoryId ?? '') ?? 0, 'movimiento', 'movimientos'),
          amount: formatMoney(round2(amount), currency),
          share: share === null ? '' : formatPercent(share, { digits: 1 }),
          width: share === null ? null : Math.round(share * 10) / 10,
        }
      }),
  }
}

/** What the empty ledger says: nothing this year, or nothing that matches (in any year, for null). */
export function emptyLedgerText(year: number | null, yearCount: number): string {
  if (year === null) return 'Ningún movimiento coincide con estos filtros.'
  return yearCount
    ? `Ningún movimiento de ${year} coincide con estos filtros.`
    : `Aún no hay movimientos en ${year}.`
}

export interface DetailField {
  label: string
  value: string
}

export interface BudgetUse {
  title: string
  /** What the category spent that month and its budget, figures alone. */
  spent: string
  planned: string
  /** Bar width, 0–100. */
  width: number
  over: boolean
}

export interface MovementDetail {
  title: string
  kicker: string
  amount: string
  tone: AmountTone
  fields: DetailField[]
  /** What a trade has besides its main data, folded under «Más datos». */
  more: DetailField[]
  budget: BudgetUse | null
  sameTitle: string
  same: DetailField[]
}

export interface DetailContext {
  currency: string
  categories: readonly Category[]
  accountName: (id: string) => string
  /** The planned amount of the movement's category for its month of `year`, its accounting year, or 0. */
  plannedFor: (tx: Transaction, year: number) => number
  /** With it, a month of another year says its year. */
  today?: Date
}

const SIDE_LABEL: Record<InvestmentSide, string> = {
  buy: 'Compra',
  sell: 'Venta',
  opening: 'Apertura',
}

/** «Compra BTC». */
function operationText(side: InvestmentSide, symbol = ''): string {
  return `${SIDE_LABEL[side]} ${symbol}`.trim()
}

/**
 * The detail of one movement: its data, how far its category went against the
 * budget that month (expenses with a budget) and the latest movements with the
 * same description.
 */
export function movementDetail(
  tx: Transaction,
  all: Transaction[],
  context: DetailContext,
): MovementDetail {
  const fields: DetailField[] = [
    { label: 'Fecha', value: formatLongDate(tx.date) },
    {
      label: isTransfer(tx.type) ? 'Cuenta origen' : 'Cuenta',
      value: context.accountName(tx.accountId),
    },
  ]
  if (isTransfer(tx.type) && tx.destinationAccountId) {
    fields.push({ label: 'Cuenta destino', value: context.accountName(tx.destinationAccountId) })
  }
  const more: DetailField[] = []
  const category = { label: 'Categoría', value: categoryName(tx, context.categories) }
  if (!isTrade(tx.type)) fields.push(category)
  else {
    more.push(category)
    if (tx.destinationAccountId) {
      more.push({
        label: 'Cuenta de inversión',
        value: context.accountName(tx.destinationAccountId),
      })
    }
    if (tx.side) fields.push({ label: 'Operación', value: operationText(tx.side, tx.symbol) })
    if (Number(tx.units) > 0) {
      fields.push({ label: 'Títulos', value: formatDecimal(Number(tx.units) || 0) })
      fields.push({
        label: 'Precio',
        value: formatUnitPrice(
          Number(tx.unitPrice) || 0,
          tx.exchange?.currency ?? context.currency,
        ),
      })
    }
    if (Number(tx.fee) > 0) {
      more.push({
        label: 'Comisión',
        value: formatMoney(Number(tx.fee) || 0, tx.exchange?.currency ?? context.currency),
      })
    }
    const { other } = movementAmounts(tx, context.currency)
    if (tx.exchange && other) {
      fields.push({ label: `Importe en ${other.currency}`, value: amountText(tx.type, other) })
      more.push({
        label: 'Cambio',
        value: `1 ${tx.exchange.currency} = ${formatExchangeRate(tx.exchange.rate)} ${context.currency}`,
      })
    }
  }
  const year = accountingYear(tx)
  const monthName =
    context.today && year !== null
      ? formatMonthOfYear(tx.month, year, context.today)
      : formatMonthName(tx.month)
  const dateMonth = Number(tx.date.slice(5, 7))
  if (dateMonth && dateMonth !== Number(tx.month)) {
    fields.push({ label: 'Cuenta en el mes', value: monthName })
  }
  if (isTrade(tx.type)) more.push({ label: 'Declarado', value: tx.declared ? 'Sí' : 'No' })
  else if (tx.declared) fields.push({ label: 'Declarado', value: 'Sí' })

  let budget: BudgetUse | null = null
  const planned = year !== null && isSpending(tx.type) ? context.plannedFor(tx, year) : 0
  if (year !== null && planned > 0) {
    const spent = round2(
      all
        .filter(
          (other) =>
            isSpending(other.type) &&
            other.categoryId === tx.categoryId &&
            inPeriod(other, { year, month: tx.month }),
        )
        .reduce((sum, other) => sum + Math.abs(Number(other.amount) || 0), 0),
    )
    budget = {
      title: `${categoryName(tx, context.categories)} · ${monthName.toLowerCase()}`,
      spent: formatMoney(spent, context.currency),
      planned: formatMoney(planned, context.currency),
      width: Math.min(100, Math.round((spent / planned) * 100)),
      over: spent > planned,
    }
  }

  const description = tx.description.trim()
  const same = description
    ? latestFirst(
        all.filter((other) => other.id !== tx.id && other.description.trim() === description),
      )
        .slice(0, 3)
        .map((other) => ({
          label: formatLongDate(other.date),
          value: movementAmount(other, context.currency),
        }))
    : []

  return {
    title: tx.description || categoryName(tx, context.categories),
    kicker: TYPE_LABEL[tx.type],
    amount: movementAmount(tx, context.currency),
    tone: amountTone(tx.type),
    fields,
    more,
    budget,
    sameTitle: `Más de ${description}`,
    same,
  }
}

export interface ProvenanceComparisonRow {
  label: string
  planned: string
  executed: string
}

export interface MovementProvenanceView {
  providerName: string | null
  recurring: boolean
  ruleId: string | null
  occurrenceStatus: string | null
  comparison: ProvenanceComparisonRow[]
  /** What was planned is not what was executed. */
  deviates: boolean
  /** The rule it comes from and how it is linked to the provider. */
  links: DetailField[]
}

export interface ProvenanceContext {
  currency: string
  occurrences: readonly PendingMovement[]
  rules: readonly RecurringRule[]
  instruments: readonly Pick<Instrument, 'id' | 'symbol'>[]
  accountName: (id: string) => string
}

const OCCURRENCE_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendiente',
  confirmed: 'Cumplida',
  skipped: 'Omitida',
  cancelled: 'Cancelada',
}

function ruleSnapshotOf(occurrence: PendingMovement | null): { id?: string; name?: string } | null {
  if (!occurrence?.ruleSnapshot) return null
  try {
    const parsed = JSON.parse(occurrence.ruleSnapshot) as { id?: unknown; name?: unknown }
    return {
      ...(typeof parsed.id === 'string' ? { id: parsed.id } : {}),
      ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
    }
  } catch {
    return null
  }
}

/**
 * Generic provenance of one movement (#664): provider name from the registry,
 * linked recurring occurrence and rule, planned vs executed values and the
 * link to the provider. Pure; the detail composes it without provider branches.
 */
export function movementProvenanceView(
  tx: Transaction,
  context: ProvenanceContext,
): MovementProvenanceView | null {
  const provenance = tx.provenance
  if (!provenance?.provider && !provenance?.recurring) return null
  const occurrence =
    context.occurrences.find((item) =>
      tx.occurrenceId ? item.id === tx.occurrenceId : item.transactionId === tx.id,
    ) ??
    context.occurrences.find((item) => item.transactionId === tx.id) ??
    null
  const snapshot = ruleSnapshotOf(occurrence)
  const ruleId = occurrence?.ruleId || snapshot?.id || null
  const rule = ruleId ? context.rules.find((item) => item.id === ruleId) : undefined
  const ruleName = rule?.description || snapshot?.name || (occurrence ? 'Regla recurrente' : null)
  const providerId = provenance.provider ?? null
  const providerName = providerId ? providerDisplayName(providerId) : null
  const currency = tx.movementCurrency || context.currency || 'EUR'
  const priceCurrency = priceCurrencyOf(tx, currency)
  const executedTotal = formatMoney(Math.abs(Number(tx.amount) || 0), currency)
  const comparison: ProvenanceComparisonRow[] = []
  // Something executed that the plan did not count on, or a price in another currency.
  let unplanned = false
  if (occurrence) {
    const planned = {
      accountId: occurrence.accountId,
      destinationAccountId: occurrence.destinationAccountId ?? tx.destinationAccountId,
      side: occurrence.side ?? tx.side,
      instrumentId: occurrence.instrumentId ?? tx.instrumentId,
    }
    if (
      planned.accountId !== tx.accountId ||
      planned.destinationAccountId !== tx.destinationAccountId
    ) {
      const route = (from: string, to: string | undefined) =>
        [from, to].flatMap((id) => (id ? [context.accountName(id)] : [])).join(' → ')
      comparison.push({
        label: 'Cuenta',
        planned: route(planned.accountId, planned.destinationAccountId),
        executed: route(tx.accountId, tx.destinationAccountId),
      })
    }
    if (
      planned.side &&
      tx.side &&
      (planned.side !== tx.side || planned.instrumentId !== tx.instrumentId)
    ) {
      const symbolOf = (id: string | undefined) =>
        context.instruments.find((instrument) => instrument.id === id)?.symbol
      comparison.push({
        label: 'Operación',
        planned: operationText(planned.side, symbolOf(planned.instrumentId)),
        executed: operationText(tx.side, tx.symbol ?? symbolOf(tx.instrumentId)),
      })
    }
    unplanned =
      Boolean(tx.side) &&
      (priceCurrency !== currency.toUpperCase() ||
        (['units', 'unitPrice', 'fee'] as const).some(
          (field) => occurrence[field] == null && Number(tx[field]) > 0,
        ))
    comparison.push({
      label: 'Fecha',
      planned: formatShortDate(occurrence.occurrenceDate),
      executed: formatShortDate(tx.date),
    })
    comparison.push({
      label: 'Importe',
      planned: formatMoney(occurrence.amount, currency),
      executed: executedTotal,
    })
    if (tx.side) {
      comparison.push({
        label: 'Títulos',
        planned: occurrence.units != null ? formatDecimal(occurrence.units) : '—',
        executed: tx.units != null ? formatDecimal(tx.units) : '—',
      })
      comparison.push({
        label: 'Precio',
        planned:
          occurrence.unitPrice != null ? formatUnitPrice(occurrence.unitPrice, currency) : '—',
        executed: tx.unitPrice != null ? formatUnitPrice(tx.unitPrice, priceCurrency) : '—',
      })
      comparison.push({
        label: 'Comisión',
        planned: occurrence.fee != null ? formatMoney(occurrence.fee, currency) : '—',
        executed: tx.fee != null ? formatMoney(tx.fee, priceCurrency) : '—',
      })
    }
  }
  const links = [
    { label: 'Regla', value: ruleName },
    { label: 'Identificador', value: provenance.externalId },
    { label: 'Vínculo', value: provenance.reason },
    { label: 'Vinculado', value: provenance.linkedAt && formatStamp(provenance.linkedAt) },
  ].flatMap(({ label, value }) => (value ? [{ label, value }] : []))
  return {
    providerName,
    recurring: Boolean(provenance.recurring),
    ruleId,
    occurrenceStatus: occurrence
      ? (OCCURRENCE_STATUS_LABEL[occurrence.status] ?? occurrence.status)
      : null,
    comparison,
    deviates:
      unplanned || comparison.some((row) => row.planned !== '—' && row.planned !== row.executed),
    links,
  }
}

// --- The phone's month line ---------------------------------------------------

/** One month of the phone's month picker. */
export interface MonthCell {
  month: Month
  /** «nov». */
  name: string
  /** The month's figure under the filters (as the month line's), or «—» without movements. */
  total: string
  /** The net went below zero; only while every type shows. */
  negative: boolean
  /** A month still to come without movements: it cannot be picked. */
  future: boolean
}

/** The twelve months of `year` with their figure under the filters (`groups`). */
export function monthCells(
  groups: readonly MonthGroup[],
  year: number,
  today: string,
  types: string[],
  currency = 'EUR',
): MonthCell[] {
  const todayYear = Number(today.slice(0, 4))
  const todayMonth = Number(today.slice(5, 7))
  return ALL_MONTHS.map((month) => {
    const rows = groups.find((group) => group.month === month)?.rows ?? []
    const net = round2(rows.reduce((sum, tx) => sum + signedAmount(tx), 0))
    return {
      month,
      name: formatMonthName(month).slice(0, 3).toLowerCase(),
      total: rows.length ? filterSummary(rows, types, currency).total : '—',
      negative: !chosenType(types) && net < 0,
      future: !rows.length && (year > todayYear || (year === todayYear && month > todayMonth)),
    }
  })
}

/** The month line's count; the type joins it only when one is chosen («4 movimientos · gastos»). */
export function monthLineCount(rows: readonly Transaction[], types: string[]): string {
  const type = chosenType(types)
  const count = plural(rows.length, 'movimiento', 'movimientos')
  return type ? `${count} · ${TYPE_NOUN[type]}` : count
}

// --- Selection and bulk actions ---------------------------------------------

/** Ids of every row, in order, also those behind «Ver más»: what «Seleccionar todo» picks. */
export function shownIds(months: readonly LedgerMonthView[]): string[] {
  return months.flatMap((month) => month.days.flatMap((day) => day.rows.map((row) => row.id)))
}

/** The bulk bar's count and the signed sum of the selection. */
export function selectionSummary(
  selected: readonly Transaction[],
  currency: string,
): { count: string; sum: string } {
  const sum = round2(selected.reduce((total, tx) => total + signedAmount(tx), 0))
  return {
    count: plural(selected.length, 'seleccionado', 'seleccionados'),
    sum: formatSignedMoney(sum, currency),
  }
}

/**
 * Types a selection can change to. Not «Ahorro» (it needs a destination account) or «Inversión» (it
 * needs its operation): those are set movement by movement.
 */
export const BULK_TYPES = movementTypeOptions(TYPE_LABEL).filter(
  (option) => !carriesDestination(option.value),
)

/**
 * The type whose categories the bulk bar offers: the new type, or the one every
 * selected movement shares; null when they mix types and none is chosen.
 */
export function bulkCategoryType(
  selected: readonly Transaction[],
  newType: TransactionType | '',
): TransactionType | null {
  if (newType) return newType
  const types = new Set(selected.map((tx) => tx.type))
  return types.size === 1 ? [...types][0] : null
}

/**
 * What the selected movements lose when their type changes to `newType`, for
 * the bulk bar to say before applying; empty when they lose nothing. Imported
 * movements never change, so they do not count.
 */
export function bulkTypeLosses(
  selected: readonly Transaction[],
  newType: TransactionType | '',
  newCategoryId: string,
  categories: readonly Category[],
): string {
  if (!newType) return ''
  const editable = selected.filter((tx) => !isProviderGoverned(tx))
  const uncategorized = newCategoryId
    ? 0
    : editable.filter((tx) => {
        const category = categoryById(categories, tx.categoryId)
        return category !== null && category.kind !== newType
      }).length
  const changing = editable.filter((tx) => tx.type !== newType)
  const trades = changing.filter((tx) => isTrade(tx.type)).length
  const transfers = changing.filter((tx) => isTransfer(tx.type)).length
  const lost = [
    uncategorized && plural(uncategorized, 'categoría', 'categorías'),
    trades && plural(trades, 'operación de inversión', 'operaciones de inversión'),
    transfers && plural(transfers, 'cuenta de destino', 'cuentas de destino'),
  ].filter((part) => typeof part === 'string')
  if (!lost.length) return ''
  const total = uncategorized + trades + transfers
  return `${total === 1 ? 'Se perderá' : 'Se perderán'} ${LIST.format(lost)}.`
}
