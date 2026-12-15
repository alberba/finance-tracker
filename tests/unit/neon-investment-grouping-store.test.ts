import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { syncSettingsUpdate } from '../../src/lib/client/command-mapping'
import { useFinancialStateStore } from '../../src/stores/financial-state'

vi.mock('../../src/lib/client/command-mapping', async () => {
  const { Effect } = await import('effect')
  return { syncSettingsUpdate: vi.fn(() => Effect.void) }
})

vi.mock('../../src/scripts/demo-mode', () => ({ isDemoMode: vi.fn(() => false) }))

import { useInvestmentGroupingStore } from '../../src/neon/sections/investment/grouping-store'
import { isDemoMode } from '../../src/scripts/demo-mode'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(isDemoMode).mockReturnValue(false)
})

describe('investment grouping preference', () => {
  it('starts grouped by account', () => {
    expect(useInvestmentGroupingStore().grouping).toBe('account')
  })

  it('keeps the choice in the shared snapshot and syncs it as a setting', () => {
    const financial = useFinancialStateStore()
    const store = useInvestmentGroupingStore()

    store.setGrouping('instrument')

    expect(store.grouping).toBe('instrument')
    expect(financial.state.investmentGrouping).toBe('instrument')
    expect(syncSettingsUpdate).toHaveBeenCalledWith({ investmentGrouping: 'instrument' })
  })

  it('does not sync a choice that is already the current one', () => {
    const store = useInvestmentGroupingStore()
    store.setGrouping('type')
    store.setGrouping('type')

    expect(syncSettingsUpdate).toHaveBeenCalledTimes(1)
  })

  it('in the demo it also persists through the local queue, not only in memory', () => {
    vi.mocked(isDemoMode).mockReturnValue(true)
    const financial = useFinancialStateStore()
    const store = useInvestmentGroupingStore()

    store.setGrouping('instrument')

    expect(store.grouping).toBe('instrument')
    expect(financial.state.investmentGrouping).toBe('instrument')
    expect(syncSettingsUpdate).toHaveBeenCalledWith({ investmentGrouping: 'instrument' })
  })

  it('follows the snapshot when another device changes it', () => {
    const financial = useFinancialStateStore()
    const store = useInvestmentGroupingStore()

    financial.commitState((draft) => {
      draft.investmentGrouping = 'type'
    })

    expect(store.grouping).toBe('type')
    expect(syncSettingsUpdate).not.toHaveBeenCalled()
  })
})
