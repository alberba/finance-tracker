// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useRecurringStore } from '../../../../src/stores/recurring'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'
import { seedRentPending } from './harness'
import { materializeDueOccurrences } from '../../../../src/lib/server/recurring/occurrences'

describe('round trip: recurring rules and pending movements', () => {
  let trip: RoundTrip | undefined
  let seededRuleId = ''
  let seededPendingId = ''

  afterEach(() => {
    trip?.cleanup()
    vi.useRealTimers()
    vi.unstubAllEnvs()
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
          id: 'old-account',
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, {
          name: 'Cuotas',
          kind: 'expense',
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
          id: 'old-rule',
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
          id: 'old-pending',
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
    // and the generated occurrence hangs off the rule's server id.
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

  it('lo que vence hoy sale pasada la medianoche del usuario y el servidor, aún en ayer, no lo duplica', async () => {
    vi.stubEnv('TZ', 'Europe/Madrid')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-02-28T23:30:00Z') })
    trip = await startRoundTrip(async (db, userId) => {
      await seedRentPending(db, userId, 'cash-rent')
    })
    const dueDates = (state: { pendingMovements: { occurrenceDate: string }[] }) =>
      state.pendingMovements.map((item) => item.occurrenceDate).toSorted()

    expect(await useRecurringStore().refreshPending()).toBe(1)
    expect(dueDates(await trip.reload())).toEqual(['2026-02-01', '2026-03-01'])

    await runWithDb(trip.testDb.db, materializeDueOccurrences(trip.userId))
    vi.setSystemTime(new Date('2026-03-01T10:00:00Z'))
    await runWithDb(trip.testDb.db, materializeDueOccurrences(trip.userId))
    const reloaded = await trip.reload()
    expect(dueDates(reloaded)).toEqual(['2026-02-01', '2026-03-01'])
    expect(reloaded.recurringRules[0].nextOccurrenceDate).toBe('2026-04-01')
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

  it.each(['este dispositivo', 'otro dispositivo'])(
    'borrar en %s el movimiento de una ocurrencia la vuelve a dejar pendiente, sin recargar',
    async (device) => {
      trip = await startRoundTrip(async (db, userId) => {
        await seedRentPending(db, userId, 'cash-rent')
      })
      expect((await useRecurringStore().confirmPending('pending-rent')).accepted).toBe(true)
      const confirmed = await trip.reload()
      expect(confirmed.pendingMovements[0].status).toBe('confirmed')
      const movement = confirmed.transactions[0]

      if (device === 'este dispositivo') {
        expect(await useMovementsStore().deleteTransaction(movement.id)).toBe(true)
        await vi.waitFor(async () => {
          await trip!.syncStore.syncNow()
          expect(await trip!.pending()).toEqual([])
        })
      } else {
        await trip.asOtherDevice([
          {
            commandId: 'other-device-remove',
            action: 'remove',
            entityType: 'transaction',
            entityId: movement.id,
            baseVersion: movement.version,
          },
        ])
      }
      await trip.syncStore.syncNow()

      const { state } = useFinancialStateStore()
      expect(state.transactions).toEqual([])
      expect(state.pendingMovements).toHaveLength(1)
      expect(state.pendingMovements[0]).toMatchObject({
        id: 'pending-rent',
        status: 'pending',
        transactionId: null,
        version: 3,
      })
    },
  )

  it('dos dispositivos crean la misma ocurrencia y convergen en la canónica sin duplicar (#656)', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    trip = await startRoundTrip(async (db, userId) => {
      const accounts = await import('../../../../src/db/repositories/accounts')
      const rules = await import('../../../../src/db/repositories/recurring-rules')
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { name: 'Vivienda', kind: 'expense' }),
      )
      await runWithDb(
        db,
        rules.create(userId, {
          name: 'Alquiler',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-01',
          lastExecutionDate: '2026-09-01',
          nextRunDate: '2026-10-01',
        }),
      )
    })
    await trip.reload()
    const rule = useRecurringStore().rules[0]
    // Otro dispositivo crea la ocurrencia de octubre y llega al servidor
    // antes de que este cliente abra la app / refresque el calendario.
    await trip.asOtherDevice([
      {
        commandId: 'other-device-october-occurrence',
        action: 'create',
        entityType: 'pendingMovement',
        data: {
          id: 'other-device-pending',
          recurringRuleId: rule.id,
          accountId: rule.accountId,
          categoryId: rule.categoryId,
          amount: rule.amount,
          currency: 'EUR',
          dueDate: '2026-10-01',
          type: 'expense',
          description: rule.description,
          status: 'pending',
        },
      },
    ])

    expect(await useRecurringStore().refreshPending()).toBe(1)
    const pendingRepo = await import('../../../../src/db/repositories/pending-movements')
    expect(await runWithDb(trip.testDb.db, pendingRepo.listByUser(trip.userId))).toHaveLength(1)

    const synced = await trip.reload()
    expect(synced.pendingMovements).toHaveLength(1)
    expect(synced.pendingMovements[0]).toMatchObject({
      id: 'other-device-pending',
      ruleId: rule.id,
      occurrenceDate: '2026-10-01',
      status: 'pending',
    })
    expect(await trip.pending()).toEqual([])
    expect(await runWithDb(trip.testDb.db, pendingRepo.listByUser(trip.userId))).toHaveLength(1)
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

  it('reconoce como noop un create duplicado de una ocurrencia ya cumplida con sus ids canónicos (#657)', async () => {
    trip = await startRoundTrip(async (db, userId) => {
      const accounts = await import('../../../../src/db/repositories/accounts')
      const rules = await import('../../../../src/db/repositories/recurring-rules')
      const pending = await import('../../../../src/db/repositories/pending-movements')
      const transactions = await import('../../../../src/db/repositories/transactions')
      const account = await runWithDb(
        db,
        accounts.create(userId, {
          id: 'dup-cash',
          name: 'Cuenta',
          kind: 'cash',
          currency: 'EUR',
          openingBalance: 0,
        }),
      )
      const category = await runWithDb(
        db,
        accounts.createCategory(userId, { id: 'dup-cat', name: 'Vivienda', kind: 'expense' }),
      )
      const rule = await runWithDb(
        db,
        rules.create(userId, {
          id: 'dup-rule',
          name: 'Alquiler',
          type: 'expense',
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          frequency: 'monthly',
          startDate: '2026-09-01',
          lastExecutionDate: '2026-09-01',
          nextRunDate: '2026-10-01',
        }),
      )
      const movement = await runWithDb(
        db,
        transactions.create(userId, {
          id: 'dup-transaction',
          accountId: account.id,
          categoryId: category.id,
          type: 'expense',
          date: '2026-10-01',
          description: 'Alquiler',
          amount: -900,
          currency: 'EUR',
        }),
      )
      await runWithDb(
        db,
        pending.create(userId, {
          id: 'canonical-occurrence',
          recurringRuleId: rule.id,
          accountId: account.id,
          categoryId: category.id,
          amount: 900,
          currency: 'EUR',
          dueDate: '2026-10-01',
          type: 'expense',
          description: 'Alquiler',
          transactionId: movement.id,
          status: 'confirmed',
        }),
      )
    })
    await trip.reload()
    const syncStore = trip.syncStore
    const rule = useRecurringStore().rules[0]
    const account = useFinancialStateStore().state.accounts[0]
    const category = useFinancialStateStore().state.categories[0]
    await syncStore.enqueueCommand({
      action: 'create',
      entityType: 'pendingMovement',
      data: {
        id: 'local-duplicate',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-10-01',
        type: 'expense',
        description: 'Alquiler',
        status: 'pending',
      },
    })
    const reloaded = await trip.reload()
    expect(syncStore.lastError).toBeNull()
    expect(await trip.pending()).toEqual([])
    expect(reloaded.pendingMovements).toHaveLength(1)
    expect(reloaded.pendingMovements[0]).toMatchObject({
      id: 'canonical-occurrence',
      status: 'confirmed',
      transactionId: 'dup-transaction',
    })
  })
})
