import type { WealthSnapshot } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  publishEntityCreate,
  publishEntityUpdate,
  settledId,
  type EntityWriteAdapter,
} from './entity-write'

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
 * id, settled through `entity-write.ts`: a balance whose account cannot be
 * resolved yet is left out and reappears on the next save once it has, the
 * same eventual-consistency gap `command-mapping.ts` documents for
 * categories. The shared publish mechanics live in `entity-write.ts`; this
 * module is the snapshot adapter.
 */

const snapshotAdapter: EntityWriteAdapter<WealthSnapshot> = {
  entityType: 'wealthSnapshot',
  collection: (state) => state.wealthSnapshots,
  buildData: async (snapshot) => {
    const currency = useFinancialStateStore().state.currency
    const balances: SnapshotBalanceCommand[] = []
    for (const [id, value] of Object.entries(snapshot.balances)) {
      const accountId = await settledId('account', id)
      if (!accountId) continue
      balances.push({ accountId, balance: value, currency })
    }
    return {
      snapshotDate: `${snapshot.year}-${String(snapshot.month).padStart(2, '0')}-01`,
      year: snapshot.year,
      month: snapshot.month,
      balances,
    }
  },
}

/**
 * Publishes the live snapshot with this id. `create` is fixed by the store at
 * acceptance: a snapshot saved for the first time is created under its minted
 * id, and later saves update that same row (folding into the still-queued
 * create while it has not landed yet, through `syncUpdate`). Returns whether
 * the command queued.
 */
export async function publishWealthSnapshotSave(
  id: string,
  { create }: { create: boolean },
): Promise<boolean> {
  return create
    ? publishEntityCreate(snapshotAdapter, id)
    : publishEntityUpdate(snapshotAdapter, id)
}
