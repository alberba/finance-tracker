import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as contributions from '../../../../src/db/repositories/contributions'
import * as transactions from '../../../../src/db/repositories/transactions'
import { runWithDb } from '../../../../src/db/database'
import seedJson from '../../../../src/data/seed.json'
import { accountsOfKind } from '../../../../src/lib/accounts'
import { startRoundTrip, type RoundTrip } from './harness'

describe('round trip: valores cero guardados en el servidor (#604)', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip(async (db, userId) => {
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          legacyId: 'zero-account',
          name: 'Cuenta cero',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { name: 'Ajuste', kind: 'expense' }),
      )
      await runWithDb(
        db,
        transactions.create(userId, {
          legacyId: 'zero-amount-movement',
          accountId: account.id,
          categoryId: category.id,
          type: 'expense',
          date: '2026-01-10',
          description: 'Movimiento a cero',
          amount: 0,
          currency: 'EUR',
        }),
      )
      await runWithDb(
        db,
        contributions.create(userId, {
          legacyId: 'zero-value-contribution',
          date: '2026-01-31',
          amount: 100,
          currency: 'EUR',
          portfolioDate: '2026-01-31',
          portfolioValue: 0,
          flow: 100,
        }),
      )
    })
  })

  afterEach(() => trip.cleanup())

  it('muestra tras recargar un movimiento con importe 0 guardado en el servidor', async () => {
    const stored = await runWithDb(trip.testDb.db, transactions.listByUser(trip.userId))
    expect(stored).toEqual([
      expect.objectContaining({ legacyId: 'zero-amount-movement', amount: 0 }),
    ])

    const reloaded = await trip.reload()

    // The State addresses the movement by the server row's id (#611), the
    // same identity the stored row carries — not by its legacyId.
    expect(reloaded.transactions).toEqual([
      expect.objectContaining({ id: stored[0].id, amount: 0 }),
    ])
    expect(reloaded.transactions[0]?.id).not.toBe('zero-amount-movement')
  })

  it('muestra tras recargar un aporte con valor liquidativo 0 guardado en el servidor', async () => {
    const stored = await runWithDb(trip.testDb.db, contributions.listByUser(trip.userId))
    expect(stored).toEqual([
      expect.objectContaining({ legacyId: 'zero-value-contribution', portfolioValue: 0 }),
    ])

    const reloaded = await trip.reload()

    // The State addresses the contribution by the server row's id (#612), the
    // same identity the stored row carries — not by its legacyId.
    expect(reloaded.contributions).toEqual([
      expect.objectContaining({ id: stored[0].id, portfolioValue: 0 }),
    ])
    expect(reloaded.contributions[0]?.id).not.toBe('zero-value-contribution')
  })
})

describe('round trip: cuenta real vacía sin datos del seed (#604)', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip()
  })

  afterEach(() => trip.cleanup())

  it('no contiene nada de seed.json tras recargar', async () => {
    const reloaded = await trip.reload()

    const seedAccountIds = new Set(seedJson.accounts.map((account) => account.id))
    const seedAssetIds = new Set(
      seedJson.accounts.filter((a) => a.kind === 'investment').map((asset) => asset.id),
    )
    const seedTransactionIds = new Set(seedJson.transactions.map((tx) => tx.id))
    const seedContributionIds = new Set(seedJson.contributions.map((item) => item.id))

    expect(reloaded.accounts).toEqual([])
    expect(accountsOfKind(reloaded.accounts, 'investment')).toEqual([])
    expect(reloaded.transactions).toEqual([])
    expect(reloaded.contributions).toEqual([])
    expect(
      reloaded.accounts.map((account) => account.id).filter((id) => seedAccountIds.has(id)),
    ).toEqual([])
    expect(
      accountsOfKind(reloaded.accounts, 'investment')
        .map((asset) => asset.id)
        .filter((id) => seedAssetIds.has(id)),
    ).toEqual([])
    expect(
      reloaded.transactions.map((tx) => tx.id).filter((id) => seedTransactionIds.has(id)),
    ).toEqual([])
    expect(
      reloaded.contributions.map((item) => item.id).filter((id) => seedContributionIds.has(id)),
    ).toEqual([])
    expect(reloaded.categories.filter((c) => c.kind === 'income').map((c) => c.name)).not.toContain(
      'Reventa',
    )
    expect(reloaded.wealthSnapshots).toEqual([])
  })
})
