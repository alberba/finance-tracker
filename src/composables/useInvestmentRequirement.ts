import { computed } from 'vue'

import { useFinancialStateStore } from '../stores/financial-state'
import { useInvestmentStore } from '../stores/investment'
import { useAccountRequirement } from './useAccountRequirement'

export type InvestmentRequirement = 'cash' | 'investment' | 'category'

/** What has to exist before an investment operation can be written down (#330). */
export function useInvestmentRequirement() {
  const financialStateStore = useFinancialStateStore()
  const investmentStore = useInvestmentStore()
  const { needsAccount } = useAccountRequirement()

  const missing = computed<InvestmentRequirement[]>(() => {
    const list: InvestmentRequirement[] = []
    if (needsAccount.value) list.push('cash')
    // A new investment account brings a category named after it: asking for
    // both would ask for the same thing twice.
    if (financialStateStore.activeInvestmentAccounts.length === 0) list.push('investment')
    else if (investmentStore.investmentCategories.length === 0) list.push('category')
    return list
  })

  return { missing }
}
