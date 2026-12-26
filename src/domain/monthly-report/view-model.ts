import { categoryNameOf } from '../../lib/categories'
import { wealthTotals } from '../../lib/finance-core'
import { formatLongDate, formatShortDate } from '../../lib/format'
import { asMonth } from '../../lib/month'
import { round2 } from '../../lib/number'
import type { State, Transaction, TransactionType } from '../../scripts/types'
import { accountLedgers } from '../investment/account-ledger'
import { accountValuesAt } from '../investment/calculations'
import type { InvestmentToday } from '../investment/investment-today'
import { hasTypeRestriction, registryMatcher, type RegistryFilters } from '../transactions/registry'
import { MOVEMENT_TYPES, isTransfer, type MovementTypeTraits } from '../transactions/movement-types'
import { latestFirst } from '../transactions/order'
import type { MonthlyReportPeriod } from './period'

/** What a report reads: movements, account names and what the position is built from. */
export type MonthlyReportState = Pick<
  State,
  'currency' | 'accounts' | 'year' | 'wealthSnapshots' | 'transactions' | 'categories'
>

/** How many of the period's latest movements the report lists. */
export const REPORT_MOVEMENT_LIMIT = 20

const TYPE_LABEL: Record<TransactionType, string> = {
  income: 'Ingresos',
  expense: 'Gastos',
  saving: 'Ahorros',
  investment: 'Inversión',
}

/** How the report shows a movement moving money: a transfer stays between the user's accounts. */
const DIRECTION: Record<MovementTypeTraits['flow'], MonthlyReportMovementRow['direction']> = {
  in: 'in',
  out: 'out',
  transfer: 'none',
}

export interface MonthlyReportSummary {
  income: number
  expense: number
  /** Income minus expenses; saving and investment are shown beside it, not taken from it. */
  net: number
  saving: number
  investment: number
}

export interface MonthlyReportCategoryRow {
  category: string
  count: number
  amount: number
  /** Share of what the categories above zero add up to, 0–100; null for a net refund. */
  share: number | null
}

export interface MonthlyReportMovementRow {
  id: string
  date: string
  description: string
  category: string
  /** The account, or «origin → destination» for a saving. */
  account: string
  type: TransactionType
  /** Always positive; `direction` says how it moves the money. */
  amount: number
  /** Income comes in, expenses and investment go out, a saving moves between accounts. */
  direction: 'in' | 'out' | 'none'
}

export interface MonthlyReportPosition {
  /** The ISO date the position is as of: the day the report is generated. */
  asOf: string
  cash: number
  investment: number
  liabilities: number
  net: number
}

export interface MonthlyReportViewModel {
  periodLabel: string
  generatedLabel: string
  currency: string
  /** The movements filters narrowing the report, as short phrases; empty when none does. */
  appliedFilters: string[]
  summary: MonthlyReportSummary
  expenseCategories: MonthlyReportCategoryRow[]
  incomeCategories: MonthlyReportCategoryRow[]
  movements: MonthlyReportMovementRow[]
  /** Movements in the period, listed or not. */
  movementCount: number
  /** Says how many movements the list leaves out; empty when it shows them all. */
  movementsNote: string
  position: MonthlyReportPosition
  hasMovements: boolean
}

/** Filters the registry adds on top of `RegistryFilters`: the test it lists by, and how to name them. */
export interface MonthlyReportExtraFilters {
  matches: (tx: Transaction) => boolean
  described: string[]
}

function datePart(tx: Transaction): string {
  return String(tx.date).slice(0, 10)
}

/** The movements a report covers, in the order of `transactions`: date in the period, filters passed. */
export function selectReportTransactions(input: {
  transactions: Transaction[]
  period: MonthlyReportPeriod
  filters: RegistryFilters
  extra?: MonthlyReportExtraFilters
  categories: MonthlyReportState['categories']
}): Transaction[] {
  const matches = registryMatcher(input.filters, (tx) =>
    categoryNameOf(input.categories, tx.categoryId),
  )
  return input.transactions.filter((tx) => {
    const date = datePart(tx)
    return (
      date >= input.period.from &&
      date <= input.period.to &&
      matches(tx) &&
      (input.extra?.matches(tx) ?? true)
    )
  })
}

function categoryRows(
  transactions: Transaction[],
  type: TransactionType,
  categories: MonthlyReportState['categories'],
): MonthlyReportCategoryRow[] {
  const byCategory = new Map<string, { count: number; amount: number }>()
  transactions.forEach((tx) => {
    if (tx.type !== type) return
    const category = categoryNameOf(categories, tx.categoryId)
    const row = byCategory.get(category) ?? { count: 0, amount: 0 }
    row.count += 1
    row.amount += Number(tx.amount || 0)
    byCategory.set(category, row)
  })
  const rows = Array.from(byCategory, ([category, row]) => ({
    category,
    count: row.count,
    amount: round2(row.amount),
  })).filter((row) => row.amount !== 0)
  const total = rows.reduce((sum, row) => sum + Math.max(0, row.amount), 0)
  return rows
    .map((row) => ({ ...row, share: row.amount > 0 ? (row.amount / total) * 100 : null }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category, 'es'))
}

function total(transactions: Transaction[], type: TransactionType): number {
  return round2(
    transactions.reduce((sum, tx) => (tx.type === type ? sum + Number(tx.amount || 0) : sum), 0),
  )
}

function describeFilters(filters: RegistryFilters, accountName: (id: string) => string): string[] {
  const described: string[] = []
  if (hasTypeRestriction(filters.types)) {
    described.push(
      filters.types.map((type) => TYPE_LABEL[type as TransactionType] ?? type).join(', '),
    )
  }
  if (filters.accountIds.length) {
    described.push(`Cuenta: ${filters.accountIds.map(accountName).join(', ')}`)
  }
  const search = filters.search.trim()
  if (search) described.push(`Búsqueda: «${search}»`)
  return described
}

function movementsNote(left: number): string {
  if (left <= 0) return ''
  return left === 1
    ? 'y 1 movimiento más no se muestra'
    : `y ${left} movimientos más no se muestran`
}

/**
 * Everything the report shows for a period: the movements whose date falls in it (the accounting
 * month does not count here) that pass the registry's filters, plus the current position, which no
 * filter narrows. Pure: it never changes `state`.
 */
export function buildMonthlyReportViewModel(input: {
  state: MonthlyReportState
  period: MonthlyReportPeriod
  filters: RegistryFilters
  extra?: MonthlyReportExtraFilters
  today: string
  /** The investment at market, for the position (`buildInvestmentToday`). */
  investmentToday?: InvestmentToday
}): MonthlyReportViewModel {
  const { state, period, filters, extra, today, investmentToday } = input
  const accountName = (id: string): string =>
    state.accounts.find((account) => account.id === id)?.name ?? id
  const inPeriod = selectReportTransactions({
    transactions: state.transactions,
    period,
    filters,
    extra,
    categories: state.categories,
  })

  const income = total(inPeriod, 'income')
  const expense = total(inPeriod, 'expense')
  const movements = latestFirst(inPeriod)
    .slice(0, REPORT_MOVEMENT_LIMIT)
    .map<MonthlyReportMovementRow>((tx) => ({
      id: tx.id,
      date: datePart(tx),
      description: tx.description,
      category: categoryNameOf(state.categories, tx.categoryId),
      account:
        isTransfer(tx.type) && tx.destinationAccountId
          ? `${accountName(tx.accountId)} → ${accountName(tx.destinationAccountId)}`
          : accountName(tx.accountId),
      type: tx.type,
      amount: Number(tx.amount || 0),
      direction: DIRECTION[MOVEMENT_TYPES[tx.type].flow],
    }))

  const month = asMonth(Number(today.slice(5, 7))) ?? 12
  // The position is today's, whatever year the app has open.
  const year = Number(today.slice(0, 4))
  const wealth = wealthTotals(
    state.accounts,
    accountValuesAt(accountLedgers({ ...state, year }), investmentToday)(year, month),
  )

  return {
    periodLabel: `${formatShortDate(period.from)} – ${formatShortDate(period.to)}`,
    generatedLabel: formatLongDate(today),
    currency: state.currency || 'EUR',
    appliedFilters: [...describeFilters(filters, accountName), ...(extra?.described ?? [])],
    summary: {
      income,
      expense,
      net: round2(income - expense),
      saving: total(inPeriod, 'saving'),
      investment: total(inPeriod, 'investment'),
    },
    expenseCategories: categoryRows(inPeriod, 'expense', state.categories),
    incomeCategories: categoryRows(inPeriod, 'income', state.categories),
    movements,
    movementCount: inPeriod.length,
    movementsNote: movementsNote(inPeriod.length - movements.length),
    position: {
      asOf: today,
      cash: wealth.liquidity,
      investment: wealth.investment,
      liabilities: wealth.liabilities,
      net: wealth.net,
    },
    hasMovements: inPeriod.length > 0,
  }
}
