import { ALL_MONTHS, type Month, type MonthOrStart } from './month'
import { round2 } from './number'
import { isTrade, movementType } from '../domain/transactions/movement-types'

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

export function getLatestSnapshotValue(
  snapshots: Record<string, Snapshot>,
  itemId: string,
  month: MonthOrStart,
): { month: Month; value: number } | null {
  for (const m of ALL_MONTHS.filter((candidate) => candidate <= month).reverse()) {
    const value = getSnapshotValue(snapshots, m, itemId)
    if (value !== null) {
      return { month: m, value }
    }
  }
  return null
}

export function computeAccountBalance(
  accountId: string,
  month: MonthOrStart,
  accounts: Entity[],
  transactions: Transaction[],
  snapshots: Record<string, Snapshot>,
): number {
  const account = accounts.find((item) => item.id === accountId)
  if (!account) {
    return 0
  }

  const latestSnapshot = getLatestSnapshotValue(snapshots, accountId, month)
  let startMonth = 0 // before January: no snapshot yet
  let balance = Number(account.openingBalance || 0)

  if (latestSnapshot) {
    startMonth = latestSnapshot.month
    balance = latestSnapshot.value
  }

  transactions.forEach((item) => {
    const isOrigin = item.accountId === accountId
    // A saving also lands in its destination account (ADR 0007).
    const flow = movementType(item.type)?.flow
    const isDestination = flow === 'transfer' && item.destinationAccountId === accountId
    if (!isOrigin && !isDestination) {
      return
    }
    const txMonth = Number(item.month)
    if (txMonth <= startMonth || txMonth > month) {
      return
    }

    const amount = Number(item.amount || 0)
    if (flow === 'transfer') {
      // Moves between cash accounts: out of the origin, into the destination, net worth unchanged.
      if (isOrigin) balance -= amount
      if (isDestination) balance += amount
    } else if (flow === 'in') {
      balance += amount
    } else if (flow === 'out') {
      balance -= amount
    }
  })

  return round2(balance)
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

export function computeInvestmentValue(
  assetId: string,
  month: MonthOrStart,
  assets: Entity[],
  transactions: Transaction[],
  snapshots: Record<string, Snapshot>,
): number {
  const asset = assets.find((item) => item.id === assetId)
  if (!asset) {
    return 0
  }

  const latestSnapshot = getLatestSnapshotValue(snapshots, assetId, month)
  let startMonth = 0 // before January: no snapshot yet
  let value = Number(asset.openingBalance || 0)

  if (latestSnapshot) {
    startMonth = latestSnapshot.month
    value = latestSnapshot.value
  }

  transactions.forEach((item) => {
    if (!isTrade(item.type)) {
      return
    }
    const txMonth = Number(item.month)
    if (txMonth <= startMonth || txMonth > month) {
      return
    }
    if (!movementBelongsToInvestmentAsset(item, asset)) {
      return
    }
    value += Number(item.amount || 0)
  })

  return round2(value)
}

export function computeLiabilityValue(
  liabilityId: string,
  month: MonthOrStart,
  liabilities: Entity[],
  snapshots: Record<string, Snapshot>,
): number {
  const liability = liabilities.find((item) => item.id === liabilityId)
  if (!liability) {
    return 0
  }

  const latestSnapshot = getLatestSnapshotValue(snapshots, liabilityId, month)
  if (latestSnapshot) {
    return round2(latestSnapshot.value)
  }

  return round2(Number(liability.openingBalance || 0))
}

/**
 * The wealth of a month over the one account collection (#608): each
 * account contributes by the `kind` it carries, so a kind change moves its
 * balance between the totals without any list to move it between.
 *
 * `investmentToday` is what the investment accounts are worth at market, for
 * the current month only (`todayAccountsAt`).
 */
export function getWealthByMonth(
  month: MonthOrStart,
  accounts: Entity[],
  transactions: Transaction[],
  snapshots: Record<string, Snapshot>,
  investmentToday?: ReadonlyMap<string, { value: number }>,
): WealthTotals {
  const investmentAssets = accounts.filter((item) => item.kind === 'investment')
  const liquidity = accounts
    .filter((item) => item.kind === 'cash' || item.kind === undefined)
    .reduce(
      (sum, item) => sum + computeAccountBalance(item.id, month, accounts, transactions, snapshots),
      0,
    )
  const investment = investmentAssets.reduce(
    (sum, item) =>
      sum +
      (investmentToday?.get(item.id)?.value ??
        computeInvestmentValue(item.id, month, investmentAssets, transactions, snapshots)),
    0,
  )
  const liabilitiesValue = accounts
    .filter((item) => item.kind === 'liability')
    .reduce((sum, item) => sum + computeLiabilityValue(item.id, month, accounts, snapshots), 0)

  return {
    liquidity: round2(liquidity),
    investment: round2(investment),
    liabilities: round2(liabilitiesValue),
    net: round2(liquidity + investment - liabilitiesValue),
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
