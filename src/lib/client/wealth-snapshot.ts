import { Effect } from 'effect'

import type { SnapshotCommitEdit } from '../../composables/useSnapshotEdit'
import type { WealthSnapshot } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { applyBalanceChanges, type BalanceChange } from '../wealth-snapshots'
import {
  awaitQueuedCreate,
  syncCreate,
  syncUpsertByKey,
  type IntentionError,
} from './command-mapping'
import { snapshotMonthKey } from '../wealth-snapshots'
import type { ClientRuntimeServices } from './runtime'
import { nothingToSend } from './unsaved-rows'

/**
 * Publishes the balances of `edits` for the live snapshot with this id, as a domain intention
 * (#610): only the accounts edited travel, so the ones another device changed in the same month
 * keep theirs. `known` is the snapshot before the edit; without one it is created under its minted
 * id, and later saves change that same row. While this device does not know it landed it is found by
 * its month, not by its id: another device may have saved that month first, and then the row keeps
 * the other's. The year and month travel on the snapshot itself, never the active year. A referenced
 * account create still landing in this tab's queue is awaited so FIFO keeps the order. False when it was not queued.
 */
export function publishWealthSnapshotSave(
  id: string,
  edits: readonly SnapshotCommitEdit[],
  known: WealthSnapshot | null,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const snapshot = liveSnapshot(id)
    if (!snapshot) return true
    const { version, year, month } = snapshot
    if (known && !edits.length) return yield* nothingToSend(snapshotMonthKey(year, month))
    const { currency } = useFinancialStateStore().state
    const balanceChanges: BalanceChange[] = edits.map((edit) => ({
      accountId: edit.id,
      balance: edit.value,
      currency,
      parts: snapshot.parts?.[edit.id] ?? null,
      ...(edit.filled ? { onlyIfMissing: true } : {}),
    }))
    for (const { accountId } of balanceChanges) yield* awaitQueuedCreate('account', accountId)
    const key = { snapshotDate: `${year}-${String(month).padStart(2, '0')}-01`, year, month }
    if (!known) {
      const balances = applyBalanceChanges([], balanceChanges)
      return yield* syncCreate('wealthSnapshot', id, { ...key, balances })
    }
    const balances = Object.entries(snapshot.balances).map(([accountId, balance]) => ({
      accountId,
      balance,
      currency,
      parts: snapshot.parts?.[accountId] ?? null,
    }))
    return yield* syncUpsertByKey(
      'wealthSnapshot',
      typeof version === 'number' ? { id, version } : null,
      (row) => row.year === year && row.month === month,
      { ...key, balances },
      { balanceChanges },
      {
        seen: {
          balanceChanges: edits
            .filter((edit) => !edit.filled)
            .map((edit) => ({ accountId: edit.id, balance: known.balances[edit.id] ?? null })),
        },
      },
    )
  })
}

function liveSnapshot(id: string): WealthSnapshot | null {
  return (
    useFinancialStateStore().state.wealthSnapshots.find((snapshot) => snapshot.id === id) ?? null
  )
}
