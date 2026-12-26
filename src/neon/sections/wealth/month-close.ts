import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted } from 'vue'

import { buildWealthViewModel, snapshotKey } from '../../../domain/wealth/view-model'
import { useSnapshotEdit } from '../../../composables/useSnapshotEdit'
import { useToday } from '../../../composables/useToday'
import { formatMonthName, formatMonthYear } from '../../../lib/format'
import { atMonth, monthFromDate, type Month } from '../../../lib/month'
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
  const { viewModel, snapshotYear, snapshotMonth } = storeToRefs(wealthStore)
  const { closeDraft, returnTo } = storeToRefs(useNeonWealthScreens())
  const { investmentToday } = storeToRefs(useMarketStore())
  const day = useToday()

  // The December of the year before says its year.
  const monthName = computed(() =>
    snapshotYear.value === financialStateStore.year
      ? formatMonthName(snapshotMonth.value)
      : formatMonthYear(snapshotMonth.value, snapshotYear.value),
  )
  const monthLower = computed(() => monthName.value.toLowerCase())

  const status = computed(() => closeStatus(viewModel.value, snapshotMonth.value, monthName.value))
  const { entries, proposals, loading } = useCloseProposals({
    year: snapshotYear,
    month: snapshotMonth,
    closed: computed(() => status.value.closed),
  })
  const edit = useSnapshotEdit({
    groups: computed(() => viewModel.value.groups),
    context: computed(() => `${snapshotYear.value}:${snapshotMonth.value}`),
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
  // The active year, whichever month is on screen.
  const yearView = computed(() => {
    const { state, year } = financialStateStore
    if (snapshotYear.value === year) return viewModel.value
    return buildWealthViewModel(state, snapshotMonth.value, year, undefined, day.value)
  })
  // The year before, read with its own year as the active one.
  const december = computed(() => {
    const { state, year } = financialStateStore
    if (snapshotYear.value !== year) return viewModel.value
    const before = { ...state, year: year - 1 }
    return buildWealthViewModel(before, 12, before.year, undefined, day.value)
  })
  // In January the December before can still be closed, and it stays while it is on screen.
  const lastYear = computed(() => {
    const { year } = financialStateStore
    const january = day.value.getFullYear() === year && day.value.getMonth() === 0
    return january || snapshotYear.value !== year ? december.value : null
  })
  // What January compares with: that December, once it is closed or while it can be.
  const beforeJanuary = computed(
    () => lastYear.value ?? (closeStatus(december.value, 12).closed ? december.value : null),
  )
  // The months that can be closed (the year so far), and the neighbours of the
  // one on screen: the arrows of «Cerrar {mes}» walk this list.
  const closeMonths = computed(() => [
    ...(lastYear.value ? [{ year: lastYear.value.year, month: 12 as const }] : []),
    ...yearView.value.months
      .filter((entry) => entry.available)
      .map(({ month }) => ({ year: yearView.value.year, month })),
  ])
  const position = computed(() =>
    closeMonths.value.findIndex(
      ({ year, month }) => year === snapshotYear.value && month === snapshotMonth.value,
    ),
  )
  const previousMonth = computed(() =>
    position.value > 0 ? closeMonths.value[position.value - 1] : null,
  )
  const nextMonth = computed(() =>
    position.value >= 0 && position.value < closeMonths.value.length - 1
      ? closeMonths.value[position.value + 1]
      : null,
  )
  const previousName = computed(() => {
    if (snapshotMonth.value > 1) return formatMonthName((snapshotMonth.value - 1) as Month)
    return beforeJanuary.value ? `Dic ${beforeJanuary.value.year}` : '—'
  })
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
  const groups = computed(() =>
    ledgerGroups(
      viewModel.value,
      snapshotMonth.value,
      monthName.value,
      snapshotMonth.value === 1 ? beforeJanuary.value : null,
    ),
  )
  const action = computed(() =>
    closeAction({
      month: snapshotMonth.value,
      name: monthName.value,
      closed: status.value.closed,
      coming: status.value.coming,
      changes: changes.value,
      invalid: !valid.value,
      pending: pending.value,
      loading: loading.value,
    }),
  )
  // A close does not take in what is written down later in its month (ADR 0013).
  const warning = computed(() => {
    const inProgress =
      snapshotYear.value === day.value.getFullYear() &&
      snapshotMonth.value === monthFromDate(day.value)
    return inProgress && action.value.label
      ? `El cierre no incluirá lo que apuntes después en ${monthLower.value}; podrás corregirlo.`
      : null
  })
  // The month in progress is at market here too (ADR 0013), like its fields, until it
  // is closed: from then on this screen shows the balances it was closed with.
  const byMonth = computed(() => {
    const today = investmentToday.value
    const { state, year } = financialStateStore
    if (today.year === year && atMonth(yearView.value.months, today.month).saved)
      return yearView.value
    return buildWealthViewModel(state, snapshotMonth.value, year, today, day.value)
  })
  const table = computed(() => monthTable(byMonth.value, lastYear.value))
  const history = computed(() => monthHistory(byMonth.value, lastYear.value))

  async function close(): Promise<void> {
    if (!action.value.label || action.value.locked) return
    const edits = closingEdits(viewModel.value.groups, edit.field)
    if (!edits) return
    const parts = new Map(entries.value.map((entry) => [entry.accountId, entry.parts]))
    const saved = await wealthStore.saveSnapshot(
      edits.map((item) => ({ ...item, parts: parts.get(item.id) })),
      {
        saved: status.value.closed
          ? `Cambios de ${monthLower.value} guardados.`
          : `${monthName.value} cerrado.`,
      },
    )
    if (!saved) return
    edit.discard()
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

  function pick({ year, month }: { year: number; month: Month }): void {
    if (year === financialStateStore.year) wealthStore.setMonth(month)
    else wealthStore.openLastDecember()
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
    snapshotYear,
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
    warning,
    table,
    history,
    close,
    discard,
    focusTitle,
    pick,
    stepMonth,
  }
}
