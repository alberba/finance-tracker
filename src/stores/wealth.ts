import type { Month } from '../lib/month'
import { defineStore } from 'pinia'
import { computed } from 'vue'

import { useToast } from '../composables/useToast'
import { useToday } from '../composables/useToday'
import type { SnapshotCommitEdit } from '../composables/useSnapshotEdit'
import { buildWealthViewModel } from '../domain/wealth/view-model'
import { newId } from '../lib/client/ids'
import { formatMonthName } from '../lib/format'
import { publishWealthSnapshotSave } from '../lib/client/wealth-snapshot'
import { wealthSnapshotOf } from '../lib/wealth-snapshots'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'

export const useWealthStore = defineStore('wealth', () => {
  const financialStateStore = useFinancialStateStore()
  const uiStore = useUiStore()
  const { showToast } = useToast()
  const ui = uiStore.ui
  const today = useToday()

  const snapshotMonth = computed(() => ui.snapshotMonth)
  const viewModel = computed(() =>
    buildWealthViewModel(
      financialStateStore.state,
      ui.snapshotMonth,
      financialStateStore.year,
      undefined,
      today.value,
    ),
  )

  function setMonth(month: Month): void {
    ui.snapshotMonth = month
  }

  /**
   * Stores the month's balances and syncs them. The snapshot is addressed by
   * its own (year, month) — the active year and the month on screen by
   * default, or an explicit other year, which saves without changing the
   * active year (#610). A first save mints the snapshot's id in the store;
   * the intention then creates or updates that same row (`notify: false`
   * leaves the notice to the caller — Patrimonio words it as closing the month).
   */
  function saveSnapshot(
    edits: SnapshotCommitEdit[],
    { notify = true, year, month }: { notify?: boolean; year?: number; month?: Month } = {},
  ): void {
    const targetMonth = month ?? ui.snapshotMonth
    const targetYear = year ?? financialStateStore.state.year

    const known = wealthSnapshotOf(
      financialStateStore.state.wealthSnapshots,
      targetYear,
      targetMonth,
    )
    const changes = edits.filter(({ id, value }) => value !== (known?.balances[id] ?? null))
    let snapshotId = ''
    financialStateStore.commitState((draft) => {
      let snapshot = wealthSnapshotOf(draft.wealthSnapshots, targetYear, targetMonth)
      if (!snapshot) {
        snapshot = { id: newId(), year: targetYear, month: targetMonth, balances: {} }
        draft.wealthSnapshots.push(snapshot)
      }
      snapshotId = snapshot.id
      edits.forEach(({ id, value, parts }) => {
        if (parts) (snapshot.parts ??= {})[id] = { ...parts }
        if (value === null) {
          delete snapshot.balances[id]
          delete snapshot.parts?.[id]
        } else {
          snapshot.balances[id] = value
        }
      })
    })
    if (!known || changes.length) {
      void useSyncStore().runIntention(
        publishWealthSnapshotSave(snapshotId, changes, known),
        undefined,
      )
    }
    if (notify) showToast(`Snapshot de ${formatMonthName(targetMonth).toLowerCase()} guardado.`)
  }

  return {
    snapshotMonth,
    viewModel,
    setMonth,
    saveSnapshot,
  }
})
