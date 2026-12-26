import { storeToRefs } from 'pinia'
import { computed, ref } from 'vue'

import { useToday } from '../../../composables/useToday'
import { accountLedgers, balancesDate } from '../../../domain/investment/account-ledger'
import { buildWealthViewModel } from '../../../domain/wealth/view-model'
import { formatAsOf, formatMonthName } from '../../../lib/format'
import type { AccountKind } from '../../../scripts/types'
import { todayISO } from '../../../scripts/utils'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMarketStore } from '../../../stores/market'
import { useWealthStore } from '../../../stores/wealth'
import { useQuotesNote } from '../../dashboard/quotes-note'
import {
  closeCard,
  closeStatus,
  composition,
  coverMonth,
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

  const month = computed(() => coverMonth(wealthStore.viewModel))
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

  const asOf = computed(() => {
    const { state, year } = financialStateStore
    const now = todayISO(today.value)
    return formatAsOf(year, balancesDate(accountLedgers(state), year, month.value, now), now)
  })
  const monthLower = computed(() => formatMonthName(month.value).toLowerCase())
  const needsAccount = computed(() => view.value.groups.every((group) => group.rows.length === 0))
  const totals = computed<MonthTotals>(() => monthTotals(view.value, month.value))
  const status = computed(() => closeStatus(view.value, month.value))
  const card = computed(() => closeCard(view.value, month.value))
  // The net worth month by month, earlier years included, for the chart's ranges.
  const chart = computed(() =>
    wealthTimeline(financialStateStore.state, evolution(view.value), financialStateStore.year),
  )
  const mix = computed(() => composition(view.value, month.value))
  const groups = computed(() => holdings(view.value, month.value, quotes.value?.short))

  function openMonths(monthsView: MonthsView = 'close'): void {
    wealthStore.setMonth(month.value)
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
