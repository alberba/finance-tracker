import {
  deriveContributionFlow,
  findLiquidityTargets,
  toSnapshotDate,
} from '../../scripts/contribution-workflow'
import { snapshotBalancesOfKind, wealthSnapshotsOfYear } from '../../lib/wealth-snapshots'
import type { Account, Contribution, State, WealthSnapshot } from '../../scripts/types'
import { parseFloatSafe, round2 } from '../../scripts/utils'

/**
 * The portfolio value a snapshot states (#610): its investment balances plus
 * the liquidity accounts', both read by the kind each account carries — the
 * same totals the old per-kind buckets held, now derived from the accounts.
 */
function getPortfolioValueFromSnapshot(
  snapshot: WealthSnapshot,
  accounts: readonly Account[],
  liquidityAccountIds: Set<string>,
): number {
  const investmentValue = round2(
    Object.values(snapshotBalancesOfKind(snapshot, accounts, 'investment')).reduce(
      (sum, value) => sum + parseFloatSafe(value, 0),
      0,
    ),
  )
  const liquidityValue = round2(
    Object.entries(snapshotBalancesOfKind(snapshot, accounts, 'cash')).reduce(
      (sum: number, [accountId, value]) => {
        if (!liquidityAccountIds.has(String(accountId))) {
          return sum
        }
        return sum + parseFloatSafe(value, 0)
      },
      0,
    ),
  )
  return round2(investmentValue + liquidityValue)
}

export function getContributionEntriesFromSnapshots(state: State): Contribution[] {
  const liquidityTargetIds = new Set(
    findLiquidityTargets(state.accounts, state.twrLiquidityAccountIds).matched.map((account) =>
      String(account.id),
    ),
  )
  const rowsByDate = new Map<string, Contribution>()

  // The active year's snapshots: the derived reading this TWR entry point has
  // always used (#610); other years' closes are their own contributions rows.
  wealthSnapshotsOfYear(state.wealthSnapshots, state.year).forEach((snapshot) => {
    const month = snapshot.month
    const date = toSnapshotDate(snapshot.year, month)
    const existing = state.contributions.find(
      (item) => String(item.portfolioDate || item.date) === date,
    )
    // A saved contribution stores the portfolio value **before** the flow.
    // The snapshot itself is already post-flow, so prefer the saved value:
    // using the snapshot total and adding the flow again double-counts it and
    // turns a flat month into a fake loss.
    const savedPortfolioValue = existing ? round2(parseFloatSafe(existing.portfolioValue, 0)) : 0
    const portfolioValue =
      savedPortfolioValue > 0
        ? savedPortfolioValue
        : getPortfolioValueFromSnapshot(snapshot, state.accounts, liquidityTargetIds)
    if (portfolioValue <= 0) {
      return
    }
    const derived = deriveContributionFlow(existing || {})
    const flow = round2(derived.flow)
    const row: Contribution = {
      id: existing?.id || `contrib-snapshot-${state.year}-${month}`,
      date,
      amount: round2(parseFloatSafe(existing?.amount, flow)),
      portfolioDate: date,
      portfolioValue,
      flow,
      flowAllocations: derived.allocations,
      flowSource: derived.flowSource,
      warnings: Array.isArray(existing?.warnings)
        ? existing.warnings.map((entry: unknown) => String(entry || '').trim()).filter(Boolean)
        : [],
    }
    rowsByDate.set(date, row)
  })

  state.contributions.forEach((item) => {
    const date = String(item.portfolioDate || item.date || '').trim()
    if (!date) {
      return
    }
    const derived = deriveContributionFlow(item || {})
    const existing = rowsByDate.get(date)
    const keepsSnapshotPortfolioValue = Boolean(existing)
    const normalizedPortfolioValue = round2(
      parseFloatSafe(
        item.portfolioValue,
        keepsSnapshotPortfolioValue ? (existing?.portfolioValue ?? 0) : 0,
      ),
    )
    const portfolioValue =
      keepsSnapshotPortfolioValue && existing
        ? round2(parseFloatSafe(existing.portfolioValue, 0))
        : normalizedPortfolioValue > 0
          ? normalizedPortfolioValue
          : round2(parseFloatSafe(existing?.portfolioValue, 0))
    if (portfolioValue <= 0) {
      return
    }
    rowsByDate.set(date, {
      id: String(item.id || existing?.id || `contrib-${date}`),
      date,
      amount: round2(parseFloatSafe(item.amount, derived.flow)),
      portfolioDate: date,
      portfolioValue,
      flow: round2(derived.flow),
      flowAllocations: derived.allocations,
      flowSource: derived.flowSource,
      warnings: Array.isArray(item?.warnings)
        ? item.warnings.map((entry: unknown) => String(entry || '').trim()).filter(Boolean)
        : [],
    })
  })

  return Array.from(rowsByDate.values()).sort((a, b) =>
    String(a.portfolioDate || a.date).localeCompare(String(b.portfolioDate || b.date)),
  )
}
