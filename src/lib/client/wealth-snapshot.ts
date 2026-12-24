import { Effect } from 'effect'

import type { WealthSnapshot } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  awaitQueuedCreate,
  syncCreate,
  syncUpsertByKey,
  type IntentionError,
} from './command-mapping'
import type { ClientRuntimeServices } from './runtime'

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
 * changing the active year. Each balance is keyed by its account's own id
 * (#624); a referenced account create still landing in this tab's queue is
 * awaited so FIFO keeps the order.
 *
 * The intention returns an effect (#625); the store action runs it.
 */
function snapshotCommand(
  snapshot: WealthSnapshot,
  currency: string,
): Effect.Effect<
  {
    snapshotDate: string
    year: number
    month: WealthSnapshot['month']
    balances: SnapshotBalanceCommand[]
  },
  IntentionError,
  ClientRuntimeServices
> {
  return Effect.gen(function* () {
    const balances: SnapshotBalanceCommand[] = []
    for (const [accountId, value] of Object.entries(snapshot.balances)) {
      yield* awaitQueuedCreate('account', accountId)
      balances.push({ accountId, balance: value, currency })
    }
    return {
      snapshotDate: `${snapshot.year}-${String(snapshot.month).padStart(2, '0')}-01`,
      year: snapshot.year,
      month: snapshot.month,
      balances,
    }
  })
}

/**
 * Publishes the live snapshot with this id. `create` is fixed by the store at
 * acceptance: a snapshot saved for the first time is created under its minted
 * id, and later saves update that same row. While this device does not know it
 * landed it is found by its month, not by its id: another device may have saved
 * that month first, and then the row keeps the other's. False when it was not queued.
 */
export function publishWealthSnapshotSave(
  id: string,
  { create }: { create: boolean },
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const snapshot = liveSnapshot(id)
    if (!snapshot) return true
    const version = snapshot.version
    const data = yield* snapshotCommand(snapshot, useFinancialStateStore().state.currency)
    if (create) return yield* syncCreate('wealthSnapshot', id, data)
    return yield* syncUpsertByKey(
      'wealthSnapshot',
      typeof version === 'number' ? { id, version } : null,
      (row) => row.year === snapshot.year && row.month === snapshot.month,
      data,
    )
  })
}

function liveSnapshot(id: string): WealthSnapshot | null {
  return (
    useFinancialStateStore().state.wealthSnapshots.find((snapshot) => snapshot.id === id) ?? null
  )
}
