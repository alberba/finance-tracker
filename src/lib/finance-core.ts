import type { Category } from '../scripts/types'
import { categoryNameOf } from './categories'
import { ALL_MONTHS, type Month, type MonthOrStart } from './month'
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
   * The account's own kind (#608): its snapshot balance is read from the
   * bucket of this kind. Absent in hand-built fixtures, where the function
   * being called already says which kind of account it was handed.
   */
  kind?: 'cash' | 'investment' | 'liability'
  /** Retired: kept so its history resolves, never offered for new movements. */
  archived?: boolean
}

type SnapshotBucket = 'accounts' | 'investments' | 'liabilities'

function snapshotBucketOf(entity: Entity, fallback: SnapshotBucket): SnapshotBucket {
  if (entity.kind === 'investment') return 'investments'
  if (entity.kind === 'liability') return 'liabilities'
  if (entity.kind === 'cash') return 'accounts'
  return fallback
}

/** The accounts still offered for new movements: the archived ones stay out. */
export function activeEntities<T extends Pick<Entity, 'archived'>>(entities: readonly T[]): T[] {
  return entities.filter((entity) => !entity.archived)
}

export interface Snapshot {
  month: Month
  accounts: Record<string, number>
  investments: Record<string, number>
  liabilities: Record<string, number>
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

export interface WealthSnapshot {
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
  kind: 'accounts' | 'investments' | 'liabilities',
  month: Month,
  itemId: string,
): number | null {
  const snapshot = snapshots[String(month)]
  if (!snapshot || !snapshot[kind]) {
    return null
  }
  const raw = snapshot[kind][itemId]
  return Number.isFinite(Number(raw)) ? Number(raw) : null
}

function getLatestSnapshotValue(
  snapshots: Record<string, Snapshot>,
  kind: 'accounts' | 'investments' | 'liabilities',
  itemId: string,
  month: MonthOrStart,
): { month: Month; value: number } | null {
  for (const m of ALL_MONTHS.filter((candidate) => candidate <= month).reverse()) {
    const value = getSnapshotValue(snapshots, kind, m, itemId)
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

  const latestSnapshot = getLatestSnapshotValue(
    snapshots,
    snapshotBucketOf(account, 'accounts'),
    accountId,
    month,
  )
  let startMonth = 0 // before January: no snapshot yet
  let balance = Number(account.openingBalance || 0)

  if (latestSnapshot) {
    startMonth = latestSnapshot.month
    balance = latestSnapshot.value
  }

  transactions.forEach((item) => {
    const isOrigin = item.accountId === accountId
    // A saving also lands in its destination account (ADR 0007).
    const isDestination = item.type === 'saving' && item.destinationAccountId === accountId
    if (!isOrigin && !isDestination) {
      return
    }
    const txMonth = Number(item.month)
    if (txMonth <= startMonth || txMonth > month) {
      return
    }

    const amount = Number(item.amount || 0)
    if (item.type === 'saving') {
      // Moves between cash accounts: out of the origin, into the destination, net worth unchanged.
      if (isOrigin) balance -= amount
      if (isDestination) balance += amount
    } else if (item.type === 'income') {
      balance += amount
    } else if (item.type === 'expense' || item.type === 'investment') {
      balance -= amount
    }
  })

  return round2(balance)
}

type InstrumentAssetLink = { id: string; investmentAssetId: string }

/**
 * Whether a movement belongs to an investment asset. An explicit
 * `instrumentId` wins over the category: the category is a label the user can
 * rename, while the instrument carries the real asset link. Category matching
 * stays as the fallback for legacy movements without an instrument.
 */
export function matchesInvestmentAsset(
  category: string,
  asset: Entity,
  instrumentId?: string,
  instruments?: InstrumentAssetLink[],
): boolean {
  if (!category || !asset) {
    return false
  }
  if (instrumentId && instruments) {
    const instrument = instruments.find((item) => item.id === instrumentId)
    if (instrument) {
      return instrument.investmentAssetId === asset.id
    }
  }
  const categorySlug = slug(category)
  return (
    categorySlug === asset.id || category.toLowerCase() === String(asset.name || '').toLowerCase()
  )
}

/**
 * Whether an investment movement belongs to an investment account. The rule:
 * the explicit destination account first (ADR 0007), then the instrument's
 * account, then the category (legacy). A destination that is no longer one of
 * the accounts does not decide, so the movement is not orphaned by it.
 */
export function movementBelongsToInvestmentAsset(
  tx: Pick<Transaction, 'categoryId' | 'instrumentId' | 'destinationAccountId'>,
  asset: Entity,
  assets: Entity[],
  instruments?: InstrumentAssetLink[],
  categoryName?: string,
): boolean {
  if (tx.destinationAccountId && assets.some((item) => item.id === tx.destinationAccountId)) {
    return tx.destinationAccountId === asset.id
  }
  return matchesInvestmentAsset(categoryName ?? '', asset, tx.instrumentId, instruments)
}

export function computeInvestmentValue(
  assetId: string,
  month: MonthOrStart,
  assets: Entity[],
  transactions: Transaction[],
  snapshots: Record<string, Snapshot>,
  instruments?: InstrumentAssetLink[],
  categories: readonly Category[] = [],
): number {
  const asset = assets.find((item) => item.id === assetId)
  if (!asset) {
    return 0
  }

  const latestSnapshot = getLatestSnapshotValue(
    snapshots,
    snapshotBucketOf(asset, 'investments'),
    assetId,
    month,
  )
  let startMonth = 0 // before January: no snapshot yet
  let value = Number(asset.openingBalance || 0)

  if (latestSnapshot) {
    startMonth = latestSnapshot.month
    value = latestSnapshot.value
  }

  transactions.forEach((item) => {
    if (item.type !== 'investment') {
      return
    }
    const txMonth = Number(item.month)
    if (txMonth <= startMonth || txMonth > month) {
      return
    }
    if (
      !movementBelongsToInvestmentAsset(
        item,
        asset,
        assets,
        instruments,
        categoryNameOf(categories, item.categoryId),
      )
    ) {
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

  const latestSnapshot = getLatestSnapshotValue(
    snapshots,
    snapshotBucketOf(liability, 'liabilities'),
    liabilityId,
    month,
  )
  if (latestSnapshot) {
    return round2(latestSnapshot.value)
  }

  return round2(Number(liability.openingBalance || 0))
}

/**
 * The wealth of a month over the one account collection (#608): each
 * account contributes by the `kind` it carries, so a kind change moves its
 * balance between the totals without any list to move it between.
 */
export function getWealthByMonth(
  month: MonthOrStart,
  accounts: Entity[],
  transactions: Transaction[],
  snapshots: Record<string, Snapshot>,
  instruments?: InstrumentAssetLink[],
  categories: readonly Category[] = [],
): WealthSnapshot {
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
      computeInvestmentValue(
        item.id,
        month,
        investmentAssets,
        transactions,
        snapshots,
        instruments,
        categories,
      ),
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
