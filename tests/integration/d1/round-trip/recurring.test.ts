// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'
import { seedRentPending } from './harness'

describe('round trip: recurring rules and pending movements', () => {
  let trip: RoundTrip | undefined
  let seededRuleId = ''
  let seededPendingId = ''

  afterEach(() => {
    trip?.cleanup()
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  it('refreshes hydrated migrated rows without recreating them', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip = await startRoundTrip(async (db, userId) => {
      const accounts = await import('../../../../src/db/repositories/accounts')
      const rules = await import('../../../../src/db/repositories/recurring-rules')
      const pending = await import('../../../../src/db/repositories/pending-movements')
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
          legacyId: 'old-account',
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, {
          name: 'Cuotas',
          kind: 'expense',
          legacyId: 'expense:Cuotas',
        }),
      )
      const rule = await runWithDb(
        db,
        rules.create(userId, {
          name: 'Cuota',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 25,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-01',
          lastExecutionDate: '2026-09-01',
          nextRunDate: '2026-10-01',
          legacyId: 'old-rule',
        }),
      )
      seededRuleId = rule.id
      const seededPending = await runWithDb(
        db,
        pending.create(userId, {
          recurringRuleId: rule.id,
          accountId: account.id,
          categoryId: category.id,
          amount: 25,
          currency: 'EUR',
          dueDate: '2026-09-01',
          type: 'expense',
          description: 'Cuota',
          legacyId: 'old-pending',
        }),
      )
      seededPendingId = seededPending.id
      // The app constructs the recurring store before sync.init hydrates its state.
      useRecurringStore()
    })
    const recurring = useRecurringStore()
    expect(await recurring.refreshPending()).toBe(1)
    expect(await recurring.refreshPending()).toBe(0)
    const reloaded = await trip.reload()
    // A migrated rule and pending are addressed by their server ids (#613),
    // never by their legacyIds, and the generated occurrence hangs off the
    // rule's server id.
    expect(reloaded.recurringRules).toEqual([expect.objectContaining({ id: seededRuleId })])
    expect(reloaded.pendingMovements).toHaveLength(2)
    expect(reloaded.pendingMovements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: seededPendingId,
          ruleId: seededRuleId,
          occurrenceKey: `${seededRuleId}:2026-09-01`,
        }),
        expect.objectContaining({
          ruleId: seededRuleId,
          occurrenceKey: `${seededRuleId}:2026-10-01`,
        }),
      ]),
    )
    expect(await trip.pending()).toEqual([])
  })

  it('keeps a pending accounting month through sync and into the confirmed movement (#573)', async () => {
    trip = await startRoundTrip(async (db, userId) => {
      await seedRentPending(db, userId, 'cash-rent')
    })
    const recurring = useRecurringStore()
    expect(
      await recurring.editPending('pending-rent', {
        date: '2026-02-01',
        accountingMonth: 3,
        accountId: 'cash-rent',
        categoryId: useFinancialStateStore().state.categories.find((c) => c.name === 'Vivienda')!
          .id,
        description: 'Alquiler',
        amount: 900,
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.pendingMovements).toHaveLength(1)
    expect(reloaded.pendingMovements[0]).toMatchObject({
      occurrenceDate: '2026-02-01',
      accountingMonth: 3,
    })

    // Confirmar tras recargar crea el movimiento en el mes contable elegido.
    const recurringAfterReload = useRecurringStore()
    expect((await recurringAfterReload.confirmPending('pending-rent')).accepted).toBe(true)
    const confirmed = await trip.reload()
    expect(confirmed.transactions).toHaveLength(1)
    expect(confirmed.transactions[0]).toMatchObject({ date: '2026-02-01', month: 3 })
  })

  it('un mes contable igual al de la fecha no vuelve como campo distinto (#573)', async () => {
    trip = await startRoundTrip(async (db, userId) => {
      await seedRentPending(db, userId, 'cash-rent')
    })
    const recurring = useRecurringStore()
    expect(
      await recurring.editPending('pending-rent', {
        date: '2026-02-01',
        accountingMonth: 2,
        accountId: 'cash-rent',
        categoryId: useFinancialStateStore().state.categories.find((c) => c.name === 'Vivienda')!
          .id,
        description: 'Alquiler',
        amount: 900,
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.pendingMovements[0].accountingMonth).toBeUndefined()
  })
})
