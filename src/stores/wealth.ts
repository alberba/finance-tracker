import type { Month } from '../lib/month'
import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'

import { useToday } from '../composables/useToday'
import type { SnapshotCommitEdit } from '../composables/useSnapshotEdit'
import { buildWealthViewModel } from '../domain/wealth/view-model'
import { newId } from '../lib/client/ids'
import { formatMonthName } from '../lib/format'
import { publishWealthSnapshotSave } from '../lib/client/wealth-snapshot'
import { snapshotMonthKey, wealthSnapshotOf } from '../lib/wealth-snapshots'
import { confirmSaved } from './confirm-saved'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'
import { useUiStore } from './ui'

export const useWealthStore = defineStore('wealth', () => {
  const financialStateStore = useFinancialStateStore()
  const uiStore = useUiStore()
  const ui = uiStore.ui
  const today = useToday()

  /** The active year in which the December before it was opened: another year leaves it. */
  const lastDecemberIn = shallowRef<number | null>(null)
  const snapshotYear = computed(() => {
    const { year } = financialStateStore
    return lastDecemberIn.value === year ? year - 1 : year
  })
  const snapshotMonth = computed<Month>(() =>
    snapshotYear.value === financialStateStore.year ? ui.snapshotMonth : 12,
  )
  /** The month on screen, read with its own year as the active one. */
  const viewModel = computed(() => {
    const year = snapshotYear.value
    const state = { ...financialStateStore.state, year }
    return buildWealthViewModel(state, snapshotMonth.value, year, undefined, today.value)
  })

  function setMonth(month: Month): void {
    lastDecemberIn.value = null
    ui.snapshotMonth = month
  }

  /** Opens the December before the active year. */
  function openLastDecember(): void {
    lastDecemberIn.value = financialStateStore.year
  }

  /**
   * Stores the month's balances and syncs them. The snapshot is addressed by
   * its own (year, month) — the ones on screen by default, or an explicit
   * other year, which saves without changing the active year (#610). A first save mints the snapshot's id in the store;
   * the intention then creates or updates that same row. `saved` is the notice
   * once queued (Patrimonio words it as closing the month). False when it was
   * not saved.
   */
  function saveSnapshot(
    written: SnapshotCommitEdit[],
    { saved, year, month }: { saved?: string; year?: number; month?: Month } = {},
  ): Promise<boolean> {
    const targetMonth = month ?? snapshotMonth.value
    const targetYear = year ?? snapshotYear.value

    const known = wealthSnapshotOf(
      financialStateStore.state.wealthSnapshots,
      targetYear,
      targetMonth,
    )
    const edits = written.map((edit) => ({
      ...edit,
      value:
        edit.value === null
          ? null
          : financialStateStore.roundAmount(edit.value, known?.balances[edit.id]),
    }))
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
        if (parts) (snapshot.parts ??= {})[id] = parts
        if (value === null) {
          delete snapshot.balances[id]
          delete snapshot.parts?.[id]
        } else {
          snapshot.balances[id] = value
        }
      })
    })
    const published = useSyncStore().publishShown(
      'wealthSnapshots',
      [snapshotMonthKey(targetYear, targetMonth)],
      publishWealthSnapshotSave(snapshotId, changes, known),
      false,
    )
    return confirmSaved(published, {
      saved: saved ?? `Snapshot de ${formatMonthName(targetMonth).toLowerCase()} guardado.`,
      failed: 'No se pudo guardar el mes. Inténtalo de nuevo.',
    })
  }

  return {
    snapshotYear,
    snapshotMonth,
    viewModel,
    setMonth,
    openLastDecember,
    saveSnapshot,
  }
})
