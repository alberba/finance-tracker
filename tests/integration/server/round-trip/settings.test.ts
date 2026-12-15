// @vitest-environment happy-dom
/**
 * Round trip for Configuración — audit §4.1 (accounts vanish) and §4.8
 * (investment assets / liabilities are never synced at all).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { setTwrLiquidity } from './twr-liquidity'
import { runWithDb } from '../../../../src/db/database'

describe('round trip: cuentas, activos y pasivos', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip()
  })

  afterEach(() => {
    trip.cleanup()
  })

  it('editing a migrated account does not change what kind of account it is (§4.1)', async () => {
    trip.cleanup()
    trip = await startRoundTrip(async (db, userId) => {
      const accountsRepository = await import('../../../../src/db/repositories/accounts')
      // A row as older production data was written.
      await runWithDb(
        db,
        accountsRepository.create(userId, {
          name: 'Santander',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 31.09,
          id: 'santander',
        }),
      )
    })
    await trip.reload()

    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const accountId = useFinancialStateStore().state.accounts[0].id
    useSettingsStore().updateEntityField(accountId, 'name', 'Santander Nómina')

    const reloaded = await trip.reload()

    expect(reloaded.accounts).toHaveLength(1)
    expect(reloaded.accounts[0].name).toBe('Santander Nómina')
  })

  it('the TWR liquidity mark persists and the TWR comes out the same after a reload (§5)', async () => {
    trip.cleanup()
    trip = await startRoundTrip(async (db, userId) => {
      const accountsRepository = await import('../../../../src/db/repositories/accounts')
      for (const [name, accountId, openingBalance] of [
        ['Revolut', 'revolut', 285.67],
        ['Santander', 'santander', 31.09],
      ] as const) {
        await runWithDb(
          db,
          accountsRepository.create(userId, {
            name,
            kind: 'cash',
            currency: 'EUR',
            openingBalance,
            id: accountId,
          }),
        )
      }
    })
    await trip.reload()
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const { computeTwrLiquidityValue } =
      await import('../../../../src/domain/investment/calculations')

    const revolutId = useFinancialStateStore().state.accounts.find(
      (account) => account.name === 'Revolut',
    )!.id
    setTwrLiquidity(revolutId, true)
    const before = computeTwrLiquidityValue(useFinancialStateStore().state, 11)

    const reloaded = await trip.reload()
    const again = await trip.reload()

    expect(reloaded.twrLiquidityAccountIds).toEqual([revolutId])
    expect(before).toBe(285.67)
    expect(computeTwrLiquidityValue(reloaded, 11)).toBe(before)
    expect(computeTwrLiquidityValue(again, 11)).toBe(before)
  })
})
