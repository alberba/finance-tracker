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
  const ocioId = settings.addCategory('expense', 'Ocio')!.id
  const accionesId = settings.addCategory('investment', 'Acciones')!.id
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
      movementCurrency: 'EUR',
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

  it('deleting an account still in use warns instead of failing, and keeps the data (§2.6)', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    useMovementsStore().addTransaction({
      date: '2026-09-01',
      month: 9,
      type: 'expense',
      accountId,
      categoryId: ocioId,
      description: 'Cine',
      amount: 12,
    })
    await trip.reload()

    const { useSettingsStore } = await import('../../../../src/stores/settings')
    useSettingsStore().removeEntity(accountId)

    await vi.waitFor(async () => {
      await trip.syncStore.flush()
      expect(trip.syncStore.lastError).toMatch(/tiene movimientos/i)
    })

    const reloaded = await trip.reload()

    expect(reloaded.accounts).toHaveLength(2)
    expect(reloaded.transactions).toHaveLength(1)
  })

  it('deleting a category still in use warns instead of failing, and keeps the data (§2.6)', async () => {
    // A category must already be a *synced* row — not just a locally-known
    // name — for a transaction created afterwards to carry its real
    // `categoryId` instead of the `null` a same-batch first reference gets
    // (audit §4.7), which is what `removeCategory`'s in-use check reads.
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const transporte = useSettingsStore().addCategory('expense', 'Transporte')!
    await trip.reload()

    const { useMovementsStore } = await import('../../../../src/stores/movements')
    useMovementsStore().addTransaction({
      date: '2026-09-01',
      month: 9,
      type: 'expense',
      accountId,
      categoryId: transporte.id,
      description: 'Metro',
      amount: 12,
    })
    await trip.reload()

    useSettingsStore().removeCategory(transporte.id)

    await vi.waitFor(async () => {
      await trip.syncStore.flush()
      expect(trip.syncStore.lastError).toMatch(/en uso/i)
    })

    const reloaded = await trip.reload()

    expect(reloaded.categories.map((c) => c.name)).toContain('Transporte')
    expect(reloaded.transactions).toHaveLength(1)
    expect(reloaded.transactions[0].categoryId).toBe(transporte.id)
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
