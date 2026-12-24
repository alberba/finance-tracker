import type { Month } from './month'
import { round2 } from './number'

export { round2 }

export type TxType = 'income' | 'expense' | 'saving' | 'investment'

export interface Transaction {
  id: string
  date: string
  month: Month
  type: TxType
  accountId: string
  /** A saving's cash account, or the investment account an investment lands in. */
  destinationAccountId?: string
  categoryId: string | null
  description?: string
  amount: number
  /** Explicit link to an instrument; wins over the category for asset matching. */
  instrumentId?: string
}

export interface Entity {
  id: string
  name: string
  openingBalance: number
  /**
   * The account's own kind (#608): which totals its balance counts towards.
   * Absent in hand-built fixtures, where the function being called already
   * says which kind of account it was handed.
   */
  kind?: 'cash' | 'investment' | 'liability'
  /** Retired: kept so its history resolves, never offered for new movements. */
  archived?: boolean
  /** Kept by hand: the month close does not say what it lacks (#703). */
  manualClose?: boolean
}

/** The accounts still offered for new movements: the archived ones stay out. */
export function activeEntities<T extends Pick<Entity, 'archived'>>(entities: readonly T[]): T[] {
  return entities.filter((entity) => !entity.archived)
}

/**
 * One month's snapshot balances, flat per account id (#610): the derived
 * reading `snapshotsByMonth` (`src/lib/wealth-snapshots.ts`) builds for one
 * year. Which kind of account a balance belongs to is read from the account,
 * never from a bucket on the snapshot.
 */
export interface Snapshot {
  month: Month
  balances: Record<string, number>
}

export interface ContributionEntry {
  id: string
  date: string
  amount: number
  portfolioDate: string
  portfolioValue: number
  flow: number
}

export interface ContributionMetric extends ContributionEntry {
  nav: number
  unitsBefore: number
  unitsAfter: number
  periodReturn: number | null
  cumulativeReturn: number | null
}

export interface WealthTotals {
  liquidity: number
  investment: number
  liabilities: number
  net: number
}

export function slug(value: string): string {
  return (
    String(value || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item'
  )
}

export function getSnapshotValue(
  snapshots: Record<string, Snapshot>,
  month: Month,
  itemId: string,
): number | null {
  const snapshot = snapshots[String(month)]
  if (!snapshot || !snapshot.balances) {
    return null
  }
  const raw = snapshot.balances[itemId]
  return Number.isFinite(Number(raw)) ? Number(raw) : null
}

/**
 * Whether an investment movement belongs to an investment account. The
 * account is the movement's own destination (#622, ADR 0012): mandatory on
 * every operation, and the only rule — the instrument's former fixed
 * account and the category (ADR 0011's order) no longer attribute anything.
 */
export function movementBelongsToInvestmentAsset(
  tx: Pick<Transaction, 'categoryId' | 'instrumentId' | 'destinationAccountId'>,
  asset: Entity,
): boolean {
  return Boolean(tx.destinationAccountId) && tx.destinationAccountId === asset.id
}

/**
 * The wealth at one month over the one account collection (#608): each
 * account contributes by the `kind` it carries, so a kind change moves its
 * balance between the totals without any list to move it between.
 *
 * `valueOf` says what each account is worth that month (`accountValuesAt`).
 */
export function wealthTotals(
  accounts: readonly Required<Pick<Entity, 'id' | 'kind'>>[],
  valueOf: (accountId: string) => number,
): WealthTotals {
  const totals = { cash: 0, investment: 0, liability: 0 }
  for (const { id, kind } of accounts) totals[kind] += valueOf(id)

  return {
    liquidity: round2(totals.cash),
    investment: round2(totals.investment),
    liabilities: round2(totals.liability),
    net: round2(totals.cash + totals.investment - totals.liability),
  }
}

export function computeContributionMetrics(entries: ContributionEntry[]): ContributionMetric[] {
  const sorted = entries.toSorted((a, b) =>
    String(a.portfolioDate || a.date).localeCompare(String(b.portfolioDate || b.date)),
  )

  if (!sorted.length) {
    return []
  }

  const rows: ContributionMetric[] = []
  const baseNav = 100
  let prevNav = baseNav
  let prevUnits = 0

  sorted.forEach((item, index) => {
    const portfolioValue = Number.isFinite(Number(item.portfolioValue))
      ? Number(item.portfolioValue)
      : 0
    const flow = Number.isFinite(Number(item.flow)) ? Number(item.flow) : Number(item.amount || 0)

    let nav: number
    let unitsBefore: number
    let unitsAfter: number
    let periodReturn: number | null
    let cumulativeReturn: number | null

    if (index === 0) {
      nav = baseNav
      unitsBefore = portfolioValue > 0 ? portfolioValue / nav : 0
      unitsAfter = nav > 0 ? unitsBefore + flow / nav : unitsBefore
      periodReturn = null
      cumulativeReturn = null
    } else {
      unitsBefore = prevUnits
      nav = unitsBefore > 0 ? portfolioValue / unitsBefore : prevNav
      if (!Number.isFinite(nav) || nav <= 0) {
        nav = prevNav
      }
      unitsAfter = nav > 0 ? unitsBefore + flow / nav : unitsBefore
      periodReturn = prevNav > 0 ? nav / prevNav - 1 : 0
      cumulativeReturn = baseNav > 0 ? nav / baseNav - 1 : 0
    }

    if (!Number.isFinite(unitsAfter)) {
      unitsAfter = unitsBefore
    }
    // Everything was taken out: what is left is the division's rounding, not a holding.
    if (Math.abs(unitsAfter) < 1e-8) {
      unitsAfter = 0
    }

    rows.push({
      ...item,
      amount: round2(item.amount),
      portfolioValue: round2(portfolioValue),
      flow: round2(flow),
      nav,
      unitsBefore,
      unitsAfter,
      periodReturn,
      cumulativeReturn,
    })

    prevNav = nav
    prevUnits = unitsAfter
  })

  return rows
}
