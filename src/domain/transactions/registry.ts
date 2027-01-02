import type { Month } from '../../lib/month'
import { round2 } from '../../lib/number'
import { foldText } from '../../lib/text'
import { TRANSACTION_TYPES, type Transaction } from '../model'
import { isSpending, netSign } from './movement-types'
import { latestFirst, oldestFirst } from './order'

export type TxSortColumn = 'date' | 'amount' | 'account' | 'type' | 'category' | 'description'
export type SortDirection = 'asc' | 'desc'

export interface TransactionSort {
  column: TxSortColumn
  direction: SortDirection
}

type Dated = Pick<Transaction, 'date' | 'month'>

/** The digit at that position; NaN when there is none. */
function digitAt(text: string, index: number): number {
  const digit = text.charCodeAt(index) - 48
  return digit >= 0 && digit <= 9 ? digit : NaN
}

/**
 * The year whose month the movement counts in. A movement can count in a
 * neighbouring month (a payslip on the 28th counts next month), so a month
 * more than half a year away from the date's month belongs to the year next
 * to it. Read by position, not with a regular expression: it runs for every movement
 * in every period.
 */
export function accountingYear(tx: Dated): number | null {
  const date = String(tx.date)
  const year =
    digitAt(date, 0) * 1000 + digitAt(date, 1) * 100 + digitAt(date, 2) * 10 + digitAt(date, 3)
  const dateMonth = digitAt(date, 5) * 10 + digitAt(date, 6)
  if (date[4] !== '-' || Number.isNaN(year + dateMonth)) return null
  const shift = Number(tx.month) - dateMonth
  if (shift < -6) return year + 1
  if (shift > 6) return year - 1
  return year
}

export interface MonthTotals {
  income: number
  expense: number
  saving: number
  investment: number
  /** Income minus expenses minus investment. */
  net: number
}

/** Whether the movement counts in that month of that year, whatever its date says. */
export function inPeriod(
  tx: Dated,
  { year, month }: { readonly year: number; readonly month: Month },
): boolean {
  return Number(tx.month) === month && accountingYear(tx) === year
}

/** Whether anything was recorded in that month or before it. */
export function recordedBy(
  transactions: readonly Dated[],
  { year, month }: { readonly year: number; readonly month: Month },
): boolean {
  return transactions.some((tx) => {
    const txYear = accountingYear(tx)
    if (txYear === null) return false
    return txYear < year || (txYear === year && Number(tx.month) <= month)
  })
}

/** What came in, went out and was invested in one month of a year. */
export function monthTotals(transactions: Transaction[], year: number, month: Month): MonthTotals {
  const totals = { income: 0, expense: 0, saving: 0, investment: 0 }
  transactions.forEach((tx) => {
    if (inPeriod(tx, { year, month })) totals[tx.type] += Number(tx.amount || 0)
  })
  const income = round2(totals.income)
  const expense = round2(totals.expense)
  const saving = round2(totals.saving)
  const investment = round2(totals.investment)
  // A saving moves money between cash accounts, so it does not reduce the net.
  return { income, expense, saving, investment, net: round2(income - expense - investment) }
}

/**
 * Running total of the expenses that count in a month, one value per day up to `upTo`. One dated
 * before the month adds up from its first day; one dated after it, on the last.
 */
export function dailyCumulative(
  transactions: readonly Transaction[],
  year: number,
  month: Month,
  upTo: number,
): number[] {
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  const daily = Array<number>(upTo).fill(0)
  for (const tx of transactions) {
    if (!isSpending(tx.type) || !inPeriod(tx, { year, month })) continue
    const day = tx.date.startsWith(prefix)
      ? Number(tx.date.slice(8, 10))
      : tx.date < prefix
        ? 1
        : upTo
    if (day >= 1 && day <= upTo) daily[day - 1] += Number(tx.amount) || 0
  }
  let total = 0
  return daily.map((value) => (total = round2(total + value)))
}

/** What the registry toolbar narrows the year down to. Empty means no filter. */
export interface RegistryFilters {
  /** Matches the description or the category. */
  search: string
  types: string[]
  accountIds: string[]
}

/**
 * Whether the chosen types narrow the registry. No type means every type, and
 * so does choosing all of them, so neither hides anything.
 */
export function hasTypeRestriction(types: string[]): boolean {
  return types.length > 0 && !TRANSACTION_TYPES.every((type) => types.includes(type))
}

export interface MonthGroup {
  month: Month
  count: number
  /** Net of the movements shown: income minus expenses and investment. */
  net: number
  rows: Transaction[]
}

/**
 * The amount as it moves the net: income adds, expenses and investment subtract, and a saving
 * moves money between cash accounts so it leaves the net alone.
 */
export function signedAmount(tx: Pick<Transaction, 'type' | 'amount'>): number {
  const sign = netSign(tx.type)
  return sign === 0 ? 0 : sign * Number(tx.amount || 0)
}

/** Whether a movement passes the search, type and account filters. */
export function registryMatcher(
  filters: RegistryFilters,
  categoryNameOf?: (tx: Transaction) => string,
): (tx: Transaction) => boolean {
  const search = foldText(filters.search.trim())
  return (tx) => {
    if (filters.types.length && !filters.types.includes(tx.type)) return false
    if (
      filters.accountIds.length &&
      !filters.accountIds.includes(tx.accountId) &&
      !(tx.destinationAccountId && filters.accountIds.includes(tx.destinationAccountId))
    )
      return false
    if (!search) return true
    return [tx.description, categoryNameOf?.(tx) ?? ''].some((text) =>
      foldText(String(text || '')).includes(search),
    )
  }
}

function sorted(rows: Transaction[], sort: TransactionSort): Transaction[] {
  if (sort.column === 'amount') {
    const direction = sort.direction === 'asc' ? 1 : -1
    return rows.sort((a, b) => (Number(a.amount || 0) - Number(b.amount || 0)) * direction)
  }
  return sort.direction === 'asc' ? rows.sort(oldestFirst) : latestFirst(rows)
}

export interface MonthFold {
  /** Months from the selected one (or the latest with movements) to the newest. */
  shown: MonthGroup[]
  /** Older months, folded away until asked for. */
  hidden: MonthGroup[]
}

/**
 * The months the ledger shows, from groups sorted newest month first: the
 * selected month, or the latest month with movements when the selected one has
 * none, plus any newer ones. Older months fold away behind a reveal. When
 * asked for everything (the filters are active or the user revealed the older
 * months), nothing folds.
 */
export function foldMonthGroups(
  groups: MonthGroup[],
  selectedMonth: Month,
  revealAll = false,
): MonthFold {
  if (revealAll) return { shown: groups, hidden: [] }
  const newest = groups[0]?.month ?? selectedMonth
  const cutoff = Math.min(selectedMonth, newest)
  return {
    shown: groups.filter((group) => group.month >= cutoff),
    hidden: groups.filter((group) => group.month < cutoff),
  }
}

/** The year's movements that match the filters, grouped by month, newest month first. */
export function buildMonthGroups(
  transactions: Transaction[],
  year: number,
  filters: RegistryFilters,
  sort: TransactionSort,
  categoryNameOf?: (tx: Transaction) => string,
): MonthGroup[] {
  const matches = registryMatcher(filters, categoryNameOf)
  const byMonth = new Map<Month, Transaction[]>()
  transactions.forEach((tx) => {
    if (accountingYear(tx) !== year || !matches(tx)) return
    const month = tx.month
    const bucket = byMonth.get(month)
    if (bucket) bucket.push(tx)
    else byMonth.set(month, [tx])
  })
  return Array.from(byMonth, ([month, rows]) => ({
    month,
    count: rows.length,
    net: round2(rows.reduce((sum, tx) => sum + signedAmount(tx), 0)),
    rows: sorted(rows, sort),
  })).sort((a, b) => b.month - a.month)
}

/** A month of a year as one number, so months count on across the turn of the year. */
export function monthPosition(year: number, month: Month): number {
  return year * 12 + month - 1
}

/**
 * The month (`monthPosition`) one step from the shown one: next to it up to the current month and,
 * past it, the nearest with movements. Null when there is none further on.
 */
export function steppedMonth(
  transactions: readonly Transaction[],
  shown: number,
  current: number,
  delta: -1 | 1,
): number | null {
  if (delta > 0 ? shown < current : shown <= current) return shown + delta
  const coming = transactions.flatMap((tx) => {
    const year = accountingYear(tx)
    const position = year === null ? current : monthPosition(year, tx.month)
    return position > current ? [position] : []
  })
  if (delta < 0) return Math.max(current, ...coming.filter((position) => position < shown))
  const later = coming.filter((position) => position > shown)
  return later.length ? Math.min(...later) : null
}

/** Years the registry can show: those with movements plus the current one, newest first. */
export function registryYears(transactions: Transaction[], currentYear: number): number[] {
  const years = new Set<number>([currentYear])
  transactions.forEach((tx) => {
    const year = accountingYear(tx)
    if (year !== null) years.add(year)
  })
  return Array.from(years).sort((a, b) => b - a)
}
