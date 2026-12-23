import { ALL_MONTHS, monthFromDate, type Month } from '../../lib/month'
import {
  computeAccountBalance,
  computeLiabilityValue,
  getSnapshotValue,
  type Entity,
  type Snapshot,
  type Transaction,
} from '../../lib/finance-core'
import { accountsOfKind } from '../../lib/accounts'
import { formatMonthName } from '../../lib/format'
import { round2 } from '../../lib/number'
import { bookValue, investmentLedgers, monthEnd } from '../investment/account-ledger'
import { todayAccountsAt, type InvestmentToday } from '../investment/investment-today'
import { hasSnapshotBalances, snapshotsByMonth, wealthSnapshotOf } from '../../lib/wealth-snapshots'
import type { AccountKind, State } from '../../scripts/types'

export interface SnapshotRowViewModel {
  id: string
  name: string
  opening: number
  calculated: number
  snapshot: number | null
  /** What an investment account is worth today; null when the view is not at market. */
  market: number | null
  /** Something it holds has a quote today. */
  quoted: boolean
}

export interface SnapshotGroupViewModel {
  kind: AccountKind
  title: string
  /** Singular and plural noun for the row count ("1 cuenta", "3 cuentas"). */
  unit: [string, string]
  rows: SnapshotRowViewModel[]
}

export interface WealthMonthViewModel {
  month: Month
  /** "Feb" */
  label: string
  /** "febrero" */
  name: string
  /** A snapshot was saved for the month. */
  saved: boolean
  /** Past or current month; later months of the current year are not yet. */
  available: boolean
}

export interface WealthHistoryRow {
  key: string
  kind: 'group' | 'item' | 'total'
  /** Group the row belongs to; none for the total. */
  group?: AccountKind
  label: string
  /** One value per month of `history.months`; debt reads negative. */
  values: number[]
}

export interface WealthViewModel {
  groups: SnapshotGroupViewModel[]
  months: WealthMonthViewModel[]
  history: { months: Month[]; rows: WealthHistoryRow[] }
}

export type SnapshotTotals = Record<AccountKind, number> & { net: number }

const GROUPS: Array<{ kind: AccountKind; title: string; unit: [string, string] }> = [
  { kind: 'cash', title: 'Liquidez', unit: ['cuenta', 'cuentas'] },
  { kind: 'investment', title: 'Inversión', unit: ['activo', 'activos'] },
  { kind: 'liability', title: 'Deuda', unit: ['pasivo', 'pasivos'] },
]

/** Debt subtracts from the net worth. */
export const GROUP_SIGN: Record<AccountKind, 1 | -1> = {
  cash: 1,
  investment: 1,
  liability: -1,
}

export function snapshotKey(kind: AccountKind, id: string): string {
  return `${kind}:${id}`
}

/**
 * A snapshot field as typed: empty means "use the calculated balance" (null),
 * Spanish decimals ("1.234,56") or a plain dot decimal; NaN when it is not a
 * number. Rounded to cents.
 */
export function parseSnapshotInput(text: string): number | null {
  let clean = String(text).replace(/[\s€]/g, '')
  if (!clean) return null
  if (clean.includes(',')) clean = clean.replace(/\./g, '').replace(',', '.')
  const value = Number(clean)
  return Number.isFinite(value) ? round2(value) : Number.NaN
}

/** The field text for a stored snapshot value: comma decimals, no thousands dots. */
export function formatSnapshotInput(value: number | null): string {
  return value === null ? '' : String(value).replace('.', ',')
}

function visibleMonthLimit(year: number): Month {
  const now = new Date()
  return year === now.getFullYear() ? monthFromDate(now) : 12
}

/**
 * The wealth of one year (`state.year` by default): its snapshots are the
 * derived reading of that year's slice of the one collection (#610), and
 * each balance is read per account — its type comes from the account's kind.
 *
 * With `today` the investment of the current month is at market. The month
 * close leaves it out: what it stores is what its fields show.
 */
export function buildWealthViewModel(
  state: State,
  month: Month,
  year: number = state.year,
  today?: InvestmentToday,
): WealthViewModel {
  const accounts = accountsOfKind(state.accounts, 'cash') as Entity[]
  const investmentAssets = accountsOfKind(state.accounts, 'investment') as Entity[]
  const liabilities = accountsOfKind(state.accounts, 'liability') as Entity[]
  const transactions = state.transactions as Transaction[]
  const snapshots: Record<string, Snapshot> = snapshotsByMonth(state.wealthSnapshots, year)

  const entities: Record<AccountKind, Entity[]> = {
    cash: accounts,
    investment: investmentAssets,
    liability: liabilities,
  }
  const ledgers = investmentLedgers(state)
  const bookOf = (id: string, m: Month, ignoredClose?: number) => {
    const ledger = ledgers.get(id)
    return ledger ? bookValue(ledger, monthEnd(year, m), ignoredClose) : 0
  }
  const balanceWith = (
    from: Record<string, Snapshot>,
    ignoredClose?: number,
  ): Record<AccountKind, (id: string, month: Month) => number> => ({
    cash: (id, m) => computeAccountBalance(id, m, accounts, transactions, from),
    investment: (id, m) => bookOf(id, m, ignoredClose),
    liability: (id, m) => computeLiabilityValue(id, m, liabilities, from),
  })
  const booked = balanceWith(snapshots)
  const balance: typeof booked = {
    ...booked,
    investment: (id, m) =>
      todayAccountsAt(today, year, m)?.get(id)?.value ?? booked.investment(id, m),
  }
  // The calculated balance of the month leaves its own snapshot out: it is what
  // the month reads once that snapshot is removed.
  const otherMonths = { ...snapshots }
  delete otherMonths[String(month)]
  const calculated = balanceWith(otherMonths, monthEnd(year, month))

  const atMarket = todayAccountsAt(today, year, month)

  const groups: SnapshotGroupViewModel[] = GROUPS.map(({ kind, title, unit }) => ({
    kind,
    title,
    unit,
    rows: entities[kind].map((item) => ({
      id: item.id,
      name: item.name,
      opening: round2(item.openingBalance || 0),
      calculated: round2(calculated[kind](item.id, month)),
      snapshot: getSnapshotValue(snapshots, month, item.id),
      market: atMarket?.get(item.id)?.value ?? null,
      quoted: atMarket?.get(item.id)?.quoted ?? false,
    })),
  }))

  const limit = visibleMonthLimit(year)
  const months: WealthMonthViewModel[] = ALL_MONTHS.map((entryMonth) => {
    const name = formatMonthName(entryMonth)
    return {
      month: entryMonth,
      label: name.slice(0, 3),
      name: name.toLowerCase(),
      saved: hasSnapshotBalances(wealthSnapshotOf(state.wealthSnapshots, year, entryMonth)),
      available: entryMonth <= limit,
    }
  })

  const historyMonths = months.filter((entry) => entry.available).map((entry) => entry.month)
  const rows: WealthHistoryRow[] = []
  const total = historyMonths.map(() => 0)
  for (const { kind, title } of GROUPS) {
    const sign = GROUP_SIGN[kind]
    const items = entities[kind].map((item) => ({
      key: snapshotKey(kind, item.id),
      kind: 'item' as const,
      group: kind,
      label: item.name,
      values: historyMonths.map((m) => round2(sign * balance[kind](item.id, m))),
    }))
    const subtotal = historyMonths.map((_, i) =>
      round2(items.reduce((sum, item) => sum + item.values[i], 0)),
    )
    subtotal.forEach((value, i) => (total[i] += value))
    rows.push({ key: kind, kind: 'group', group: kind, label: title, values: subtotal }, ...items)
  }
  rows.push({ key: 'total', kind: 'total', label: 'Total', values: total.map(round2) })

  return { groups, months, history: { months: historyMonths, rows } }
}
