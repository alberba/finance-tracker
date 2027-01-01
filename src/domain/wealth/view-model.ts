import { ALL_MONTHS, monthFromDate, type Month } from '../../lib/month'
import { getSnapshotValue } from '../../lib/finance-core'
import { accountsOfKind } from '../../lib/accounts'
import { formatMonthName } from '../../lib/format'
import { parseMoneyInput, round2, withoutCurrency } from '../../lib/number'
import { readSum } from '../../lib/sum-input'
import { accountLedgers, bookValue, monthEnd } from '../investment/account-ledger'
import { buildRecordedValues } from '../investment/positions'
import { accountValuesAt } from '../investment/calculations'
import { baseCurrencyOf } from '../investment/exchange-rates'
import { recordedBy } from '../transactions/registry'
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
  /** Its first day has come: a month of a coming year is shown, but cannot be closed yet. */
  reached: boolean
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
  year: number
  /** The base currency every value is in. */
  currency: string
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
 * A snapshot field as typed: empty means "use the calculated balance" (null);
 * otherwise what its sum comes to («1513,69 + 200») or what `parseMoneyInput`
 * reads, rounded to cents.
 */
export function parseSnapshotInput(text: string): number | null {
  if (!withoutCurrency(String(text))) return null
  const value = readSum(text)?.value ?? parseMoneyInput(text)
  return Number.isNaN(value) ? value : round2(value)
}

/** The field text for a stored snapshot value: comma decimals, no thousands dots. */
export function formatSnapshotInput(value: number | null): string {
  return value === null ? '' : String(value).replace('.', ',')
}

/** The last month of a year reached so far. */
export function visibleMonthLimit(year: number, now: Date): Month {
  return year === now.getFullYear() ? monthFromDate(now) : 12
}

/**
 * The month whose close comes first: the one before `now`'s while it is open and
 * something had been recorded by then, else the last one reached. An opening is what
 * there already was, so it does not count as recorded.
 */
export function monthToClose(state: State, now: Date): { year: number; month: Month } {
  const { year } = state
  const month = visibleMonthLimit(year, now)
  if (year !== now.getFullYear()) return { year, month }

  const before =
    month === 1 ? { year: year - 1, month: 12 as Month } : { year, month: (month - 1) as Month }
  const closed = state.wealthSnapshots.filter(hasSnapshotBalances)
  if (wealthSnapshotOf(closed, before.year, before.month)) return { year, month }

  const until = monthEnd(before.year, before.month)
  const recorded =
    closed.some((snapshot) => monthEnd(snapshot.year, snapshot.month) < until) ||
    recordedBy(
      state.transactions.filter((tx) => tx.side !== 'opening'),
      before,
    )
  return recorded ? before : { year, month }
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
  now = new Date(),
): WealthViewModel {
  const ledgers = accountLedgers(state)
  const valuesAt = accountValuesAt(ledgers, today)
  // The calculated balance of the month leaves its own snapshot out: it is what
  // the month reads once that snapshot is removed.
  const recorded = buildRecordedValues({ ...state, year }, month, ledgers, today?.fxRates)
  const calculated = (id: string) => {
    const at = monthEnd(year, month)
    const ledger = ledgers.get(id)
    return recorded.get(id) ?? (ledger ? bookValue(ledger, at, at) : 0)
  }
  const snapshots = snapshotsByMonth(state.wealthSnapshots, year)

  const atMarket = todayAccountsAt(today, year, month)

  const groups: SnapshotGroupViewModel[] = GROUPS.map(({ kind, title, unit }) => ({
    kind,
    title,
    unit,
    rows: accountsOfKind(state.accounts, kind).map((item) => ({
      id: item.id,
      name: item.name,
      opening: round2(item.openingBalance || 0),
      calculated: calculated(item.id),
      snapshot: getSnapshotValue(snapshots, month, item.id),
      market: atMarket?.get(item.id)?.value ?? null,
      quoted: atMarket?.get(item.id)?.quoted ?? false,
    })),
  }))

  const limit = visibleMonthLimit(year, now)
  const months: WealthMonthViewModel[] = ALL_MONTHS.map((entryMonth) => {
    const name = formatMonthName(entryMonth)
    return {
      month: entryMonth,
      label: name.slice(0, 3),
      name: name.toLowerCase(),
      saved: hasSnapshotBalances(wealthSnapshotOf(state.wealthSnapshots, year, entryMonth)),
      available: entryMonth <= limit,
      reached: entryMonth <= limit && year <= now.getFullYear(),
    }
  })

  const historyMonths = months.filter((entry) => entry.available).map((entry) => entry.month)
  const rows: WealthHistoryRow[] = []
  const total = historyMonths.map(() => 0)
  for (const { kind, title } of GROUPS) {
    const sign = GROUP_SIGN[kind]
    const items = accountsOfKind(state.accounts, kind).map((item) => ({
      key: snapshotKey(kind, item.id),
      kind: 'item' as const,
      group: kind,
      label: item.name,
      values: historyMonths.map((m) => round2(sign * valuesAt(year, m)(item.id))),
    }))
    const subtotal = historyMonths.map((_, i) =>
      round2(items.reduce((sum, item) => sum + item.values[i], 0)),
    )
    subtotal.forEach((value, i) => (total[i] += value))
    rows.push({ key: kind, kind: 'group', group: kind, label: title, values: subtotal }, ...items)
  }
  rows.push({ key: 'total', kind: 'total', label: 'Total', values: total.map(round2) })

  return {
    year,
    currency: baseCurrencyOf(state),
    groups,
    months,
    history: { months: historyMonths, rows },
  }
}
