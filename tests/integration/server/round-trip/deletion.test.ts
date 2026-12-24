// @vitest-environment happy-dom
/**
 * Round trip for borrados — audit §2.6: SQLite enforces every FK and the DDL
 * declares no `ON DELETE CASCADE`, so a delete that doesn't clean up what it
 * owns, or reject what it doesn't, used to surface as a raw
 * `FOREIGN KEY constraint failed` (a 500 that jams the sync queue) instead
 * of either quietly succeeding or telling the user why it can't.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'

async function seedAccountAndCategory(trip: RoundTrip) {
  const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
  const { useSettingsStore } = await import('../../../../src/stores/settings')
  const financialState = useFinancialStateStore()
  const settings = useSettingsStore()
  const ocioId = (await settings.addCategory('expense', 'Ocio'))!.id
  const accionesId = (await settings.addCategory('investment', 'Acciones'))!.id
  settings.addEntity('cash', 'Revolut', '100')
  settings.addEntity('investment', 'Cartera', '0')
  // The account's own identity, read from the state instead of assumed from
  // its name: a new entity carries the id the client minted (ADR 0001).
  const accountId = financialState.accounts[0].id
  const investmentAccountId = financialState.accounts.find((a) => a.kind === 'investment')!.id
  await trip.reload()
  return { accountId, ocioId, accionesId, investmentAccountId }
}

describe('round trip: borrar avisa en vez de fallar', () => {
  let trip: RoundTrip
  let accountId: string
  let ocioId: string
  let accionesId: string
  let investmentAccountId: string

  beforeEach(async () => {
    trip = await startRoundTrip()
    ;({ accountId, ocioId, accionesId, investmentAccountId } = await seedAccountAndCategory(trip))
  })

  afterEach(() => {
    trip.cleanup()
  })

  it('deleting an investment movement deletes its operation with it, without error (§2.6)', async () => {
    const { useInvestmentStore } = await import('../../../../src/stores/investment')
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    useInvestmentStore().addMovement({
      date: '2026-09-12',
      time: '10:30',
      side: 'buy',
      symbol: 'VWCE',
      categoryId: accionesId,
      unitPrice: '120.50',
      units: '10',
      fee: '1.20',
      currency: 'EUR',
      accountId,
      destinationAccountId: investmentAccountId,
      declared: false,
    })
    const withMovement = await trip.reload()
    const movementId = withMovement.transactions.find((tx) => tx.type === 'investment')!.id

    useMovementsStore().deleteTransaction(movementId)

    const reloaded = await trip.reload()

    expect(reloaded.transactions).toHaveLength(0)
    expect(trip.syncStore.lastError).toBeFalsy()

    const transactionsRepository = await import('../../../../src/db/repositories/transactions')
    expect(
      await runWithDb(
        trip.testDb.db,
        transactionsRepository.getTradeDetailByTransaction(trip.userId, movementId),
      ),
    ).toBeUndefined()
  })

  // What another device just added is not in this one's state, so the app
  // cannot refuse beforehand: the server does, and everything comes back.
  function movementFromOtherDevice(categoryId: string) {
    return trip.asOtherDevice([
      {
        commandId: 'other-device-movement',
        action: 'create',
        entityType: 'transaction',
        entityId: 'other-device-movement',
        data: {
          date: '2026-09-01',
          type: 'expense',
          accountId,
          categoryId,
          description: 'Cine',
          amount: 12,
          currency: 'EUR',
        },
      },
    ])
  }

  it('deleting an account another device is using shows why and keeps the data (§2.6)', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    await movementFromOtherDevice(ocioId)

    useSettingsStore().removeEntity(accountId)

    await vi.waitFor(async () => {
      await trip.syncStore.flush()
      expect(trip.syncStore.lastError).toMatch(/tiene movimientos/i)
    })

    const reloaded = await trip.reload()

    expect(reloaded.accounts).toHaveLength(2)
    expect(reloaded.transactions).toHaveLength(1)
  })

  it('deleting a category another device is using shows why and keeps the data (§2.6)', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    await movementFromOtherDevice(ocioId)

    useSettingsStore().removeCategory(ocioId)

    await vi.waitFor(async () => {
      await trip.syncStore.flush()
      expect(trip.syncStore.lastError).toMatch(/en uso/i)
    })

    const reloaded = await trip.reload()

    expect(reloaded.categories.map((c) => c.name)).toContain('Ocio')
    expect(reloaded.transactions[0].categoryId).toBe(ocioId)
  })

  it('deleting a recurring rule with a pending occurrence does not fail (§2.6)', async () => {
    // Seeded directly (like a row older production data would have written)
    // instead of through `addRule` + `refreshPending`, whose occurrence
    // generation depends on the real clock — this test only cares that
    // *removing* a rule that already has a pending occurrence attached to
    // it (`pending_movements.recurring_rule_id` is NOT NULL, no cascade in
    // the DDL) never surfaces a raw FK violation.
    trip.cleanup()
    trip = await startRoundTrip(async (db, userId) => {
      const accountsRepository = await import('../../../../src/db/repositories/accounts')
      const recurringRulesRepository =
        await import('../../../../src/db/repositories/recurring-rules')
      const pendingMovementsRepository =
        await import('../../../../src/db/repositories/pending-movements')
      const account = await runWithDb(
        db,
        accountsRepository.create(userId, {
          name: 'Revolut',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
          id: 'revolut',
        }),
      )
      const destination = await runWithDb(
        db,
        accountsRepository.create(userId, {
          name: 'Fondos',
          kind: 'investment',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const marketRepository = await import('../../../../src/db/repositories/market')
      const instrument = await runWithDb(
        db,
        marketRepository.createInstrument({
          symbol: 'VWCE',
          market: 'XETRA',
          type: 'etf',
          currency: 'EUR',
        }),
      )
      const rule = await runWithDb(
        db,
        recurringRulesRepository.create(userId, {
          name: 'Aportación mensual VWCE',
          type: 'investment',
          accountId: account.id,
          destinationAccountId: destination.id,
          amount: 200,
          currency: 'EUR',
          frequency: 'monthly',
          instrumentId: instrument.id,
        }),
      )
      await runWithDb(
        db,
        pendingMovementsRepository.create(userId, {
          recurringRuleId: rule.id,
          accountId: account.id,
          destinationAccountId: destination.id,
          amount: 200,
          currency: 'EUR',
          dueDate: '2026-10-01',
          type: 'investment',
          instrumentId: instrument.id,
        }),
      )
    })

    const withRule = await trip.reload()
    expect(withRule.recurringRules).toHaveLength(1)
    expect(withRule.pendingMovements).toHaveLength(1)
    const ruleId = withRule.recurringRules[0].id

    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    await useRecurringStore().removeRule(ruleId)
    await trip.syncStore.flush()

    const reloaded = await trip.reload()

    expect(reloaded.recurringRules).toHaveLength(0)
    expect(reloaded.pendingMovements).toHaveLength(0)
  })
})
