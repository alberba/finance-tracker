import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  snapshotBalancesOfKind,
  snapshotsByMonth,
  wealthSnapshotOf,
  wealthSnapshotsOfYear,
} from '../../src/lib/wealth-snapshots'
import { normalizeState } from '../../src/scripts/state'
import type { Account, WealthSnapshot } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'

// #610: every wealth snapshot lives in one collection by id, with its balances
// per account. «The snapshots of a year» and «the balances of this kind of
// account» are derived readings of that collection; changing the active year
// must not move a single snapshot in the store.

const accounts: Account[] = [
  { id: 'bank', kind: 'cash', name: 'Banco', openingBalance: 0 },
  { id: 'funds', kind: 'investment', name: 'Fondos', openingBalance: 0 },
  { id: 'loan', kind: 'liability', name: 'Préstamo', openingBalance: 0 },
]

const snapshots: WealthSnapshot[] = [
  { id: 'snap-2025-02', year: 2025, month: 2, balances: { bank: 900 } },
  {
    id: 'snap-2026-01',
    year: 2026,
    month: 1,
    balances: { bank: 1000, funds: 2000, loan: 300 },
  },
]

describe('lecturas derivadas de los snapshots de patrimonio (#610)', () => {
  it('«los del año» filtra la colección única sin tocarla', () => {
    expect(wealthSnapshotsOfYear(snapshots, 2026)).toEqual([snapshots[1]])
    expect(wealthSnapshotOf(snapshots, 2025, 2)?.id).toBe('snap-2025-02')
    expect(snapshotsByMonth(snapshots, 2026)).toEqual({
      '1': { month: 1, balances: { bank: 1000, funds: 2000, loan: 300 } },
    })
  })

  it('los saldos por tipo salen del kind de la cuenta, no de un bucket guardado', () => {
    const snapshot = snapshots[1]
    expect(snapshotBalancesOfKind(snapshot, accounts, 'cash')).toEqual({ bank: 1000 })
    expect(snapshotBalancesOfKind(snapshot, accounts, 'investment')).toEqual({ funds: 2000 })
    expect(snapshotBalancesOfKind(snapshot, accounts, 'liability')).toEqual({ loan: 300 })

    // If the account changes kind, its stored balance reads under the new kind.
    const rekindled = accounts.map((account) =>
      account.id === 'bank' ? { ...account, kind: 'investment' as const } : account,
    )
    expect(snapshotBalancesOfKind(snapshot, rekindled, 'investment')).toEqual({
      bank: 1000,
      funds: 2000,
    })
  })

  it('normalizeState conserva todos los años por id y sin histórico aparte', () => {
    const state = normalizeState({
      year: 2026,
      accounts,
      wealthSnapshots: snapshots,
    })

    expect(state.wealthSnapshots).toEqual(snapshots)
    expect('historicalSnapshots' in state).toBe(false)
    expect('snapshots' in state).toBe(false)
  })

  describe('cambiar el año activo', () => {
    beforeEach(() => {
      setActivePinia(createPinia())
    })

    it('no modifica el store: solo cambian las lecturas derivadas', () => {
      const financial = useFinancialStateStore()
      financial.replaceState(normalizeState({ year: 2026, accounts, wealthSnapshots: snapshots }))
      const before = financial.state.wealthSnapshots

      financial.commitState((draft) => {
        draft.year = 2025
      })

      expect(financial.state.year).toBe(2025)
      expect(financial.state.wealthSnapshots).toEqual(before)
      expect(wealthSnapshotsOfYear(financial.state.wealthSnapshots, 2025)).toEqual([snapshots[0]])
      expect(snapshotsByMonth(financial.state.wealthSnapshots, 2026)['1']?.balances.bank).toBe(1000)
    })
  })
})
