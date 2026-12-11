import { describe, expect, it } from 'vitest'

import { buildDataSummaryViewModel } from '../../src/domain/data/view-model'
import type { State } from '../../src/scripts/types'

describe('buildDataSummaryViewModel', () => {
  it('resume los totales sin la línea de origen ni de último guardado local', () => {
    const state = {
      transactions: [{}, {}],
      wealthSnapshots: [{ id: 'snap-2026-01', year: 2026, month: 1, balances: {} }],
      contributions: [{}, {}, {}],
      meta: { source: 'sync', savedAt: '2026-01-01T00:00:00.000Z' },
    } as unknown as State

    expect(buildDataSummaryViewModel(state)).toEqual({
      totalTransactions: 2,
      totalSnapshots: 1,
      totalContributions: 3,
    })
  })
})
