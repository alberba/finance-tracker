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
    const { twrLiquidityAt } = await import('../../../../src/domain/investment/calculations')

    const revolutId = useFinancialStateStore().state.accounts.find(
      (account) => account.name === 'Revolut',
    )!.id
    setTwrLiquidity(revolutId, true)
    const before = twrLiquidityAt(useFinancialStateStore().state)(11)

    const reloaded = await trip.reload()
    const again = await trip.reload()

    expect(reloaded.twrLiquidityAccountIds).toEqual([revolutId])
    expect(before).toBe(285.67)
    expect(twrLiquidityAt(reloaded)(11)).toBe(before)
    expect(twrLiquidityAt(again)(11)).toBe(before)
  })

  it('con otra moneda base, un cambio no redondea lo guardado que nadie ha tocado', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const { useBudgetStore } = await import('../../../../src/stores/budget')
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    const { useWealthStore } = await import('../../../../src/stores/wealth')
    const settings = useSettingsStore()
    await settings.addEntity('cash', 'Banco', '1234.56')
    await settings.addEntity('cash', 'Hucha', '0')
    await settings.addCategory('expense', 'Ocio')
    await settings.addCategory('saving', 'Viaje')
    const { accounts, categories } = useFinancialStateStore().state
    const [bank, piggy] = accounts.map(({ id }) => id)
    const leisure = categories.find(({ name }) => name === 'Ocio')!.id
    const travel = categories.find(({ name }) => name === 'Viaje')!.id
    const month = { year: 2026, month: 3 as const }
    const goal = { name: 'Japón', categoryId: travel, targetAmount: 1000.55, monthlyAmount: 50.25 }
    const charge = {
      amount: 9.99,
      accountId: bank,
      categoryId: leisure,
      frequency: 'monthly',
    } as const
    const plan = Array<number>(11).fill(12.34)
    await useBudgetStore().saveBudgetPlan(leisure, 2026, [12.34, ...plan])
    await useGoalsStore().addSavingGoal(goal)
    await useMovementsStore().addSubscription({
      ...charge,
      name: 'Música',
      firstChargeDate: '2099-01-05',
    })
    await useWealthStore().saveSnapshot(
      [
        { id: bank, value: 1000.55 },
        { id: piggy, value: 20 },
      ],
      month,
    )
    await settings.saveCurrency('JPY')
    const before = await trip.reload()

    await useSettingsStore().saveEntity(bank, 'Banco 2', 1234.56)
    await useBudgetStore().saveBudgetPlan(leisure, 2026, [50, ...plan])
    await useGoalsStore().updateSavingGoal(before.goals.find(({ name }) => name === 'Japón')!.id, {
      ...goal,
      name: 'Kioto',
    })
    await useMovementsStore().updateSubscription(before.subscriptions[0].id, {
      ...charge,
      name: 'Radio',
      nextChargeDate: '2099-01-05',
    })
    await useWealthStore().saveSnapshot(
      [
        { id: bank, value: 1000.55 },
        { id: piggy, value: 30 },
      ],
      month,
    )

    const after = await trip.reload()
    expect(after.accounts.find(({ id }) => id === bank)).toMatchObject({
      name: 'Banco 2',
      openingBalance: 1234.56,
    })
    expect(after.budgetCells.map(({ amount }) => amount).toSorted()).toEqual([...plan, 50])
    expect(after.goals.find(({ name }) => name === 'Kioto')).toMatchObject({
      targetAmount: 1000.55,
      monthlyAmount: 50.25,
    })
    expect(after.subscriptions[0]).toMatchObject({ name: 'Radio', amount: 9.99 })
    expect(after.wealthSnapshots[0].balances).toEqual({ [bank]: 1000.55, [piggy]: 30 })
  })
})
