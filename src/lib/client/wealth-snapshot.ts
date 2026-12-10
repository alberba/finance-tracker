import type { WealthSnapshot } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { settledAccountId } from './account-write'
import { syncCreate, syncUpdate } from './command-mapping'

interface SnapshotBalanceCommand {
  accountId: string
  balance: number
  currency: string
}

/**
 * Saving a wealth snapshot as a domain intention (#610, following the pattern
 * #607 fixed for categories and #609 for budget cells): the snapshot is
 * addressed by its own id — minted in the store when the snapshot is first
 * saved — and its command is rebuilt from the live state in the store, never
 * from the year that happens to be active. The year and month travel on the
 * snapshot itself, so saving another year's snapshot does not require
 * changing the active year. Each balance is referenced by its account's own
 * id (`settledAccountId`), waiting for a still-queued account create to land
 * first; a balance whose account cannot be resolved yet is left out (warned,
 * not silently dropped) and reappears on the next save once it has, the same
 * eventual-consistency gap `command-mapping.ts` documents for categories.
 */
async function snapshotCommand(
  snapshot: WealthSnapshot,
  currency: string,
): Promise<{
  snapshotDate: string
  year: number
  month: WealthSnapshot['month']
  balances: SnapshotBalanceCommand[]
}> {
  const balances: SnapshotBalanceCommand[] = []
  for (const [id, value] of Object.entries(snapshot.balances)) {
    const accountId = await settledAccountId(id)
    if (!accountId) continue
    balances.push({ accountId, balance: value, currency })
  }
  return {
    snapshotDate: `${snapshot.year}-${String(snapshot.month).padStart(2, '0')}-01`,
    year: snapshot.year,
    month: snapshot.month,
    balances,
  }
}

/**
 * Publishes the live snapshot with this id. `create` is fixed by the store at
 * acceptance: a snapshot saved for the first time is created under its minted
 * id, and later saves update that same row (folding into the still-queued
 * create while it has not landed yet, through `syncUpdate`).
 */
export async function publishWealthSnapshotSave(
  id: string,
  { create }: { create: boolean },
): Promise<void> {
  const snapshot = liveSnapshot(id)
  if (!snapshot) return
  const data = await snapshotCommand(snapshot, useFinancialStateStore().state.currency)
  if (create) {
    await syncCreate('wealthSnapshot', id, data)
  } else {
    await syncUpdate('wealthSnapshot', id, data)
  }
}

function liveSnapshot(id: string): WealthSnapshot | null {
  return (
    useFinancialStateStore().state.wealthSnapshots.find((snapshot) => snapshot.id === id) ?? null
  )
}
