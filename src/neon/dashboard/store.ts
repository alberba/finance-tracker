import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'

import { useSectionNavigation } from '../../composables/useSectionNavigation'
import type { SectionId } from '../../config/app-sections'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMarketStore } from '../../stores/market'
import { useRecurringStore } from '../../stores/recurring'
import { useUiStore } from '../../stores/ui'
import { usePendingPurchasesStore } from '../layout/pending-purchases'
import type { ChartRange } from '../ui/chart-range'
import { buildNeonDashboardViewModel } from './view-model'

/**
 * Presentation state of the dashboard. A store rather than component
 * state so the chart range survives leaving the section and coming back:
 * the section unmounts on every navigation, the store does not.
 */
export const useNeonDashboardStore = defineStore('neon-dashboard', () => {
  const financialStateStore = useFinancialStateStore()
  const marketStore = useMarketStore()
  const recurringStore = useRecurringStore()
  const uiStore = useUiStore()
  const { navigateTo } = useSectionNavigation()
  const range = shallowRef<ChartRange>('1a')

  const viewModel = computed(() =>
    buildNeonDashboardViewModel({
      state: financialStateStore.state,
      pending: recurringStore.openPendingMovements,
      range: range.value,
      today: recurringStore.resolveToday(),
      investmentToday: marketStore.investmentToday,
    }),
  )

  /** Opens Movimientos with the registry already searching for `query`. */
  function searchMovements(query: string): void {
    uiStore.ui.txFilters.search = query.trim()
    navigateTo('transactions')
  }

  /** Confirms the open pending movements that lack nothing. */
  function confirmAllPending(): void {
    usePendingPurchasesStore().confirmReady()
  }

  return {
    viewModel,
    range,
    searchMovements,
    confirmAllPending,
    navigate: (section: SectionId) => navigateTo(section),
  }
})
