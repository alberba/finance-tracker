import { describe, expect, it } from 'vitest'

import seedJson from '../../src/data/seed.json'
import { normalizeState } from '../../src/scripts/state'

describe('normalizeState fuera del demo (#604)', () => {
  it('sin ningún campo no rellena el estado con datos de seed.json', () => {
    const state = normalizeState({})

    const seedAccountIds = new Set(seedJson.accounts.map((account) => account.id))
    const seedAssetIds = new Set(seedJson.investmentAssets.map((asset) => asset.id))
    const seedTransactionIds = new Set(seedJson.transactions.map((tx) => tx.id))
    const seedContributionIds = new Set(seedJson.contributions.map((item) => item.id))

    expect(state.accounts).toEqual([])
    expect(state.investmentAssets).toEqual([])
    expect(state.transactions).toEqual([])
    expect(state.contributions).toEqual([])
    expect(
      state.accounts.map((account) => account.id).filter((id) => seedAccountIds.has(id)),
    ).toEqual([])
    expect(
      state.investmentAssets.map((asset) => asset.id).filter((id) => seedAssetIds.has(id)),
    ).toEqual([])
    expect(
      state.transactions.map((tx) => tx.id).filter((id) => seedTransactionIds.has(id)),
    ).toEqual([])
    expect(
      state.contributions.map((item) => item.id).filter((id) => seedContributionIds.has(id)),
    ).toEqual([])
    expect(state.categories.filter((c) => c.kind === 'income').map((c) => c.name)).not.toContain(
      'Reventa',
    )
    expect(state.snapshots).toEqual({})
  })
})
