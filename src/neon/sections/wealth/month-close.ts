import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted } from 'vue'

import { buildWealthViewModel, snapshotKey } from '../../../domain/wealth/view-model'
import { useSnapshotEdit } from '../../../composables/useSnapshotEdit'
import { useToast } from '../../../composables/useToast'
import { useToday } from '../../../composables/useToday'
import { formatMonthName } from '../../../lib/format'
import { atMonth, type Month } from '../../../lib/month'
import type { AccountKind } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'
import { useWealthStore } from '../../../stores/wealth'
import { useCloseProposals } from './close-proposals'
import { closeFieldOf } from './close-reason-links'
import { monthHistory } from './mobile-view-model'
import { useNeonWealthScreens } from './wealth-screens'
import {
  closeAction,
  closeNote,
  closeStatus,
  closingEdits,
  ledgerGroups,
  monthTable,
  type CloseNote,
} from './view-model'

// «Balance por meses»: close a month by writing down the real balance of each
// account (an empty field keeps the calculated one). An investment whose content
// is quoted starts filled with its value at the month end. Shared by the desktop and
// the mobile composition, which only differ in how they lay the form out.
export function useMonthClose() {
  const financialStateStore = useFinancialStateStore()
  const wealthStore = useWealthStore()
  const { viewModel, snapshotMonth } = storeToRefs(wealthStore)
  const { closeDraft, returnTo } = storeToRefs(useNeonWealthScreens())
  const { investmentToday } = storeToRefs(useMarketStore())
  const { showToast } = useToast()
  const day = useToday()

  const status = computed(() => closeStatus(viewModel.value, snapshotMonth.value))
  const { entries, proposals, loading } = useCloseProposals({
    month: snapshotMonth,
    closed: computed(() => status.value.closed),
  })
  const edit = useSnapshotEdit({
    groups: computed(() => viewModel.value.groups),
    context: computed(() => `${financialStateStore.year}:${snapshotMonth.value}`),
    proposals,
    draft: closeDraft,
    commit: () => undefined,
  })
  const { totals, changes, valid } = edit

  // Back from solving a reason in another section: on to that account again.
  onMounted(async () => {
    const accountId = returnTo.value
    returnTo.value = null
    if (!accountId) return
    await nextTick()
    closeFieldOf(accountId)?.focus()
  })

  // The year only shows when it is not the one in progress.
  const title = computed(() => {
    const { year } = financialStateStore
    return year === investmentToday.value.year
      ? 'Balance por meses'
      : `Balance por meses de ${year}`
  })
  const monthName = computed(() => formatMonthName(snapshotMonth.value))
  const monthLower = computed(() => monthName.value.toLowerCase())
  // The months that can be closed (the year so far), and the neighbours of the
  // one on screen: the arrows of «Cerrar {mes}» walk this list.
  const closeMonths = computed(() =>
    viewModel.value.months.filter((entry) => entry.available).map((entry) => entry.month),
  )
  const position = computed(() => closeMonths.value.indexOf(snapshotMonth.value))
  const previousMonth = computed(() =>
    position.value > 0 ? closeMonths.value[position.value - 1] : null,
  )
  const nextMonth = computed(() =>
    position.value >= 0 && position.value < closeMonths.value.length - 1
      ? closeMonths.value[position.value + 1]
      : null,
  )
  const previousName = computed(() =>
    previousMonth.value === null ? '—' : formatMonthName(previousMonth.value),
  )
  const notes = computed(
    () =>
      new Map<string, CloseNote>(
        entries.value.map((entry) => [
          snapshotKey('investment', entry.accountId),
          closeNote(entry, edit.field('investment', entry.accountId)),
        ]),
      ),
  )
  const pending = computed(() => [...notes.value.values()].filter((note) => note.pending).length)
  const groups = computed(() => ledgerGroups(viewModel.value, snapshotMonth.value))
  const action = computed(() =>
    closeAction({
      month: snapshotMonth.value,
      closed: status.value.closed,
      changes: changes.value,
      invalid: !valid.value,
      pending: pending.value,
      loading: loading.value,
    }),
  )
  // The month in progress is at market here too (ADR 0013), like its fields, until it
  // is closed: from then on this screen shows the balances it was closed with.
  const byMonth = computed(() => {
    const today = investmentToday.value
    const { state, year } = financialStateStore
    if (today.year === year && atMonth(viewModel.value.months, today.month).saved)
      return viewModel.value
    return buildWealthViewModel(state, snapshotMonth.value, year, today, day.value)
  })
  const table = computed(() => monthTable(byMonth.value))
  const history = computed(() => monthHistory(byMonth.value))

  function close(): void {
    if (!action.value.label || action.value.locked) return
    const edits = closingEdits(viewModel.value.groups, edit.field)
    if (!edits) return
    const wasClosed = status.value.closed
    const parts = new Map(entries.value.map((entry) => [entry.accountId, entry.parts]))
    wealthStore.saveSnapshot(
      edits.map((item) => ({ ...item, parts: parts.get(item.id) })),
      { notify: false },
    )
    edit.discard()
    showToast(
      wasClosed ? `Cambios de ${monthLower.value} guardados.` : `${monthName.value} cerrado.`,
    )
    focusTitle()
  }

  function discard(): void {
    edit.discard()
    focusTitle()
  }

  /** For an action whose button goes away with it. */
  function focusTitle(): void {
    void nextTick(() =>
      document.getElementById('wealth-close-title')?.focus({ preventScroll: true }),
    )
  }

  function pick(month: Month): void {
    wealthStore.setMonth(month)
  }

  function stepMonth(delta: -1 | 1): void {
    const target = delta === -1 ? previousMonth.value : nextMonth.value
    if (target !== null) pick(target)
  }

  function noteOf(kind: AccountKind, id: string): CloseNote | undefined {
    return notes.value.get(snapshotKey(kind, id))
  }

  /** The elements that say how a field was filled and, while it is left to do, what it lacks. */
  function describedBy(kind: AccountKind, id: string): string | undefined {
    const note = noteOf(kind, id)
    if (!note) return undefined
    return note.pending ? `close-note-${id} close-reason-${id}` : `close-note-${id}`
  }

  return {
    title,
    snapshotMonth,
    edit,
    totals,
    changes,
    valid,
    monthName,
    monthLower,
    previousMonth,
    nextMonth,
    previousName,
    status,
    groups,
    noteOf,
    describedBy,
    action,
    table,
    history,
    close,
    discard,
    focusTitle,
    pick,
    stepMonth,
  }
}
