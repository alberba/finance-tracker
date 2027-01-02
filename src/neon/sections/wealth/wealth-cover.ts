import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'

import { useToday } from '../../../composables/useToday'
import {
  buildWealthViewModel,
  monthToClose,
  visibleMonthLimit,
} from '../../../domain/wealth/view-model'
import { formatAsOf, formatMonthName, formatMonthOfYear } from '../../../lib/format'
import { toSnapshotDate } from '../../../domain/investment/contribution-flow'
import type { AccountKind } from '../../../domain/model'
import { todayISO } from '../../../lib/dates'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'
import { useWealthStore } from '../../../stores/wealth'
import { useQuotesNote } from '../../dashboard/quotes-note'
import {
  closeCard,
  closeStatus,
  composition,
  evolution,
  holdings,
  monthTotals,
  type MonthTotals,
} from './view-model'
import { wealthTimeline } from './evolution-range'
import { useNeonWealthScreens, type MonthsView } from './wealth-screens'

// What the cover of Patrimonio reads, shared by its two compositions (desktop
// and mobile): the month it talks about, its figures and the chosen chart,
// plus the account whose sheet is open.
export function useWealthCover() {
  const financialStateStore = useFinancialStateStore()
  const wealthStore = useWealthStore()
  const marketStore = useMarketStore()
  const quotes = useQuotesNote()
  const today = useToday()
  const screens = useNeonWealthScreens()
  const { range } = storeToRefs(screens)

  const month = computed(() => visibleMonthLimit(financialStateStore.year, today.value))
  // The shared view-model is the month close's: at the month it is on and without
  // quotes. The cover reads its own month, with the investment at market.
  const view = computed(() =>
    buildWealthViewModel(
      financialStateStore.state,
      month.value,
      financialStateStore.year,
      marketStore.investmentToday,
      today.value,
    ),
  )

  const asOf = computed(() =>
    formatAsOf(toSnapshotDate(financialStateStore.year, month.value), todayISO(today.value)),
  )
  const monthName = computed(() =>
    formatMonthOfYear(month.value, financialStateStore.year, today.value),
  )
  const monthLower = computed(() => monthName.value.toLowerCase())
  const needsAccount = computed(() => view.value.groups.every((group) => group.rows.length === 0))
  const totals = computed<MonthTotals>(() => monthTotals(view.value, month.value))
  // A month left open is closed before the one in progress.
  const closing = computed(() => monthToClose(financialStateStore.state, today.value))
  const closingView = computed(() => {
    const { year } = closing.value
    if (year === financialStateStore.year) return view.value
    const before = { ...financialStateStore.state, year }
    return buildWealthViewModel(before, closing.value.month, year, undefined, today.value)
  })
  // In another working year, with its year.
  const closingName = computed(() =>
    financialStateStore.year === today.value.getFullYear()
      ? formatMonthName(closing.value.month)
      : formatMonthOfYear(closing.value.month, closing.value.year, today.value),
  )
  const status = computed(() =>
    closeStatus(closingView.value, closing.value.month, closingName.value),
  )
  const card = computed(() => closeCard(closingView.value, closing.value.month, closingName.value))
  // The net worth month by month, earlier years included, for the chart's ranges.
  const chart = computed(() =>
    wealthTimeline(financialStateStore.state, evolution(view.value), financialStateStore.year),
  )
  const mix = computed(() => composition(view.value, month.value))
  const groups = computed(() =>
    holdings(view.value, month.value, quotes.value?.short, monthName.value),
  )

  function openMonths(monthsView: MonthsView = 'close'): void {
    if (monthsView === 'history') wealthStore.setMonth(month.value)
    else if (closing.value.year === financialStateStore.year)
      wealthStore.setMonth(closing.value.month)
    else wealthStore.openLastDecember()
    screens.go('months', monthsView)
  }

  // The panel keeps the last account while it slides out.
  const openAccount = ref<{ kind: AccountKind; id: string } | null>(null)
  const shownAccount = ref<{ kind: AccountKind; id: string } | null>(null)
  const detailOpen = computed({
    get: () => openAccount.value !== null,
    set: (open) => {
      if (!open) openAccount.value = null
    },
  })

  function showAccount(kind: AccountKind, id: string): void {
    openAccount.value = shownAccount.value = { kind, id }
  }

  return {
    year: computed(() => financialStateStore.year),
    currency: computed(() => financialStateStore.currency),
    month,
    view,
    asOf,
    monthName,
    monthLower,
    needsAccount,
    totals,
    status,
    card,
    chart,
    mix,
    groups,
    range,
    openMonths,
    shownAccount,
    detailOpen,
    showAccount,
  }
}
