import { accountById } from './accounts'
import type { Month } from './month'
import type { Account, AccountKind, WealthSnapshot } from '../scripts/types'

/**
 * Derived readings of the wealth snapshot collection (#610, following the
 * pattern #607 fixed for categories, #608 for accounts and #609 for budget
 * cells): the store keeps every snapshot by the server's id, with one
 * balance per account, and «the snapshots of a year», «the balance of this
 * account» and «the balances of the cash accounts» are computed from that
 * one collection — never stored apart, and never split by the active year.
 * An account's type is the `kind` it carries (#608), so the balances by type
 * are read from the accounts, not from buckets on the snapshot.
 */

/** One month's balances, keyed by month (1-12): what the balance calculators read. */
export interface MonthSnapshotBalances {
  month: Month
  balances: Record<string, number>
}

/** A snapshot's natural key: its year and month. */
export function snapshotMonthKey(year: number, month: Month): string {
  return `${year}-${month}`
}

/** The snapshot of a year and month; `null` when none was saved for it. */
export function wealthSnapshotOf(
  snapshots: readonly WealthSnapshot[] | undefined,
  year: number,
  month: Month,
): WealthSnapshot | null {
  return (
    (snapshots ?? []).find((snapshot) => snapshot.year === year && snapshot.month === month) ?? null
  )
}

/** Every snapshot of one year, in stored order. */
export function wealthSnapshotsOfYear(
  snapshots: readonly WealthSnapshot[] | undefined,
  year: number,
): WealthSnapshot[] {
  return (snapshots ?? []).filter((snapshot) => snapshot.year === year)
}

/** The years that have at least one snapshot, ascending. */
export function wealthSnapshotYears(snapshots: readonly WealthSnapshot[] | undefined): number[] {
  return [...new Set((snapshots ?? []).map((snapshot) => snapshot.year))].sort((a, b) => a - b)
}

/**
 * One year's snapshots keyed by month: the derived reading the month-by-month
 * calculators consume for a single year (the active one, or a past one when a
 * chart reaches back), with each month's balances flat per account.
 */
export function snapshotsByMonth(
  snapshots: readonly WealthSnapshot[] | undefined,
  year: number,
): Record<string, MonthSnapshotBalances> {
  const byMonth: Record<string, MonthSnapshotBalances> = {}
  for (const snapshot of wealthSnapshotsOfYear(snapshots, year)) {
    byMonth[String(snapshot.month)] = { month: snapshot.month, balances: snapshot.balances }
  }
  return byMonth
}

/** What an account held when it was closed. */
export interface CloseParts {
  /** By instrument id: its value, or null without a price. */
  readonly holdings: Readonly<Record<string, number | null>>
  /** The money with no instrument: missing when there was none, null when nobody knows how much. */
  readonly other?: number | null
  /**
   * The units held before the month closed and what they cost, by instrument id: the ones
   * written down later were in `other`.
   */
  readonly before?: Readonly<Record<string, { readonly units: number; readonly cost: number }>>
}

/** A change to one account's balance, as the commands carry it (`balanceChanges`). */
export interface BalanceChange {
  accountId: string
  /** Null takes the balance out. */
  balance: number | null
  currency: string
  /** What the account held; missing in the commands from before it was kept. */
  parts?: CloseParts | null
  /** Filled in by the app, not by the person: it never replaces a balance already there. */
  onlyIfMissing?: boolean
}

interface StoredBalance {
  accountId?: string | null
  balance: number | null
  parts?: CloseParts | null
}

/**
 * `next` as it is stored over `stored`: a balance that says nothing of its parts keeps the
 * stored ones while the amount is the same, and has none once it is another.
 */
export function keepParts<Balance extends StoredBalance>(
  stored: readonly StoredBalance[],
  next: readonly Balance[],
): Balance[] {
  return next.map((balance) => {
    if (balance.parts !== undefined) return balance
    const before = stored.find((item) => item.accountId === balance.accountId)
    return before?.parts && before.balance === balance.balance
      ? { ...balance, parts: before.parts }
      : balance
  })
}

/** The balances once changed: the accounts no change names keep theirs. */
export function applyBalanceChanges<Balance extends StoredBalance>(
  balances: readonly Balance[],
  changes: readonly BalanceChange[],
): Array<Balance | (BalanceChange & { balance: number })> {
  const stored = new Set(balances.map((balance) => balance.accountId))
  const applied = changes.filter(
    (change) => !(change.onlyIfMissing && stored.has(change.accountId)),
  )
  const changed = new Set<unknown>(applied.map((change) => change.accountId))
  return [
    ...balances.filter((balance) => !changed.has(balance.accountId)),
    ...keepParts(
      balances,
      applied.filter(
        (change): change is BalanceChange & { balance: number } => change.balance !== null,
      ),
    ),
  ]
}

/** Whether a snapshot holds any balance: without balances it is not a snapshot (GLOSSARY). */
export function hasSnapshotBalances(snapshot: WealthSnapshot | null | undefined): boolean {
  return Boolean(snapshot && Object.keys(snapshot.balances).length > 0)
}

/**
 * The balances of one snapshot that belong to accounts of `kind`: the type of
 * an account is read from the account itself (#608), so a kind change moves
 * its balance between these readings without touching the snapshot.
 */
export function snapshotBalancesOfKind(
  snapshot: WealthSnapshot,
  accounts: readonly Account[],
  kind: AccountKind,
): Record<string, number> {
  const balances: Record<string, number> = {}
  for (const [accountId, balance] of Object.entries(snapshot.balances)) {
    if (accountById(accounts, accountId)?.kind === kind) balances[accountId] = balance
  }
  return balances
}
