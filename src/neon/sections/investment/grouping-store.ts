import { defineStore } from 'pinia'
import { computed } from 'vue'

import { syncSettingsUpdate } from '../../../lib/client/command-mapping'
import { type InvestmentGrouping } from '../../../lib/investment-grouping'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useSyncStore } from '../../../stores/sync'

/**
 * How the cover of Inversión groups its positions (#562): by account, by
 * instrument or by type. Stored as a sync user preference in the shared
 * financial snapshot, like the home's layout, so it survives a reload and
 * follows the user to another device. In the demo the same settingsUpdate
 * lands in its local queue (#606) and survives a reload the same way, as
 * the theme already did.
 */
export const useInvestmentGroupingStore = defineStore('neon-investment-grouping', () => {
  const financialState = useFinancialStateStore()
  const grouping = computed(() => financialState.state.investmentGrouping)

  function setGrouping(next: InvestmentGrouping): void {
    if (next === grouping.value) return
    financialState.commitState((draft) => {
      draft.investmentGrouping = next
    })
    void useSyncStore().runIntention(syncSettingsUpdate({ investmentGrouping: next }), undefined)
  }

  return { grouping, setGrouping }
})
