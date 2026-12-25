// @vitest-environment happy-dom
/**
 * Round trip for subscriptions — audit §3.1, bug (a) of issue #134.
 *
 * The row does reach the database; what fails is reading it back, so only a test that
 * crosses both directions can see it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'
import type { State } from '../../../../src/scripts/types'

describe('round trip: subscriptions', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-09-13T10:00:00Z')
    trip = await startRoundTrip()
  })

  afterEach(() => {
    trip.cleanup()
    vi.useRealTimers()
  })

  it('keeps the start date and frequency when the user edits a subscription', async () => {
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useMovementsStore } = await import('../../../../src/stores/movements')

    const financialState = useFinancialStateStore()
    const ocioId = (await useSettingsStore().addCategory('expense', 'Ocio'))!.id
    useSettingsStore().addEntity('cash', 'Revolut', '0')
    await trip.reload()

    const accountId = financialState.accounts[0].id
    const movements = useMovementsStore()
    movements.addSubscription({
      name: 'Netflix',
      amount: 13.99,
      accountId,
      categoryId: ocioId,
      frequency: 'monthly',
      firstChargeDate: '2026-09-20',
    })
    await trip.reload()

    const editableFinancialState = useFinancialStateStore()
    const editableMovements = useMovementsStore()
    expect(
      await editableMovements.updateSubscription(editableFinancialState.subscriptions[0].id, {
        name: 'Netflix Premium',
        amount: 19.99,
        accountId,
        categoryId: ocioId,
        frequency: 'quarterly',
        nextChargeDate: '2026-09-20',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.subscriptions[0]).toMatchObject({
      name: 'Netflix Premium',
      startDate: '2026-09-20',
      nextChargeDate: '2026-09-20',
      frequency: 'quarterly',
    })
  })

  async function createNetflix(firstChargeDate: string) {
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useMovementsStore } = await import('../../../../src/stores/movements')

    const financialState = useFinancialStateStore()
    const ocioId = (await useSettingsStore().addCategory('expense', 'Ocio'))!.id
    useSettingsStore().addEntity('cash', 'Revolut', '0')
    await trip.reload()

    const accountId = financialState.accounts[0].id
    useMovementsStore().addSubscription({
      name: 'Netflix',
      amount: 13.99,
      accountId,
      categoryId: ocioId,
      frequency: 'monthly',
      firstChargeDate,
    })
    await trip.reload()
    return { accountId, ocioId, subscription: useFinancialStateStore().subscriptions[0] }
  }

  it('al editar el próximo cobro, la nueva fecha es el ancla y persiste tras recargar', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')

    const { accountId, ocioId, subscription } = await createNetflix('2026-10-10')
    expect(subscription).toMatchObject({ startDate: '2026-10-10', nextChargeDate: '2026-10-10' })
    expect(
      await useMovementsStore().updateSubscription(subscription.id, {
        name: 'Netflix',
        amount: 13.99,
        accountId,
        categoryId: ocioId,
        frequency: 'monthly',
        nextChargeDate: '2026-10-15',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.subscriptions[0]).toMatchObject({
      startDate: '2026-10-15',
      nextChargeDate: '2026-10-15',
    })

    vi.setSystemTime('2026-11-16T10:00:00Z')
    const afterDue = await trip.reload()
    expect(
      afterDue.transactions
        .filter((transaction) => transaction.description === 'Netflix')
        .map((transaction) => transaction.date)
        .toSorted(),
    ).toEqual(['2026-10-15', '2026-11-15'])
    expect(afterDue.subscriptions[0].nextChargeDate).toBe('2026-12-15')

    // Con una fecha de fin de mes el ajuste se conserva en los cobros siguientes.
    expect(
      await useMovementsStore().updateSubscription(afterDue.subscriptions[0].id, {
        name: 'Netflix',
        amount: 13.99,
        accountId,
        categoryId: ocioId,
        frequency: 'monthly',
        nextChargeDate: '2027-01-31',
      }),
    ).toBe(true)

    vi.setSystemTime('2027-03-05T10:00:00Z')
    const afterMonthEnd = await trip.reload()
    expect(
      afterMonthEnd.transactions
        .filter((transaction) => transaction.description === 'Netflix')
        .map((transaction) => transaction.date)
        .toSorted(),
    ).toEqual(['2026-10-15', '2026-11-15', '2027-01-31', '2027-02-28'])
    expect(afterMonthEnd.subscriptions[0]).toMatchObject({
      startDate: '2027-01-31',
      nextChargeDate: '2027-03-31',
    })
  })

  it('al guardar, una activa nunca queda con un cobro pasado ni genera gastos retroactivos', async () => {
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const { useMovementsStore } = await import('../../../../src/stores/movements')

    const { accountId, ocioId, subscription } = await createNetflix('2026-09-13')

    // Solo cambia la frecuencia, pero el próximo cobro guardado ya pasó sin
    // poder apuntarse (su cuenta se borró mientras tanto): se conserva el
    // ancla y rige el primer avance futuro con la nueva frecuencia.
    useFinancialStateStore().commitState((draft) => {
      draft.subscriptions[0].nextChargeDate = '2026-08-15'
      draft.subscriptions[0].accountId = 'borrada'
    })
    expect(
      await useMovementsStore().updateSubscription(subscription.id, {
        name: 'Netflix',
        amount: 13.99,
        accountId,
        categoryId: ocioId,
        frequency: 'quarterly',
        nextChargeDate: '2026-08-15',
      }),
    ).toBe(true)

    const afterFrequencyOnly = await trip.reload()
    expect(afterFrequencyOnly.subscriptions[0]).toMatchObject({
      frequency: 'quarterly',
      startDate: '2026-09-13',
      nextChargeDate: '2026-11-13',
    })

    // Una fecha pasada elegida ahora es la nueva ancla y tampoco se materializa.
    expect(
      await useMovementsStore().updateSubscription(afterFrequencyOnly.subscriptions[0].id, {
        name: 'Netflix',
        amount: 13.99,
        accountId,
        categoryId: ocioId,
        frequency: 'quarterly',
        nextChargeDate: '2026-08-10',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.subscriptions[0]).toMatchObject({
      frequency: 'quarterly',
      startDate: '2026-08-10',
      nextChargeDate: '2026-11-10',
    })
    expect(
      reloaded.transactions
        .filter((transaction) => transaction.description === 'Netflix')
        .map((transaction) => transaction.date),
    ).toEqual(['2026-09-13'])
  })

  it('una suscripción en pausa puede editar su fecha, sigue en pausa y al reactivarse cobra en la primera fecha futura del ancla editada', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')

    const { accountId, ocioId, subscription } = await createNetflix('2026-10-10')
    useMovementsStore().setSubscriptionActive(subscription.id, false)
    await trip.reload()

    expect(
      await useMovementsStore().updateSubscription(subscription.id, {
        name: 'Netflix',
        amount: 13.99,
        accountId,
        categoryId: ocioId,
        frequency: 'monthly',
        nextChargeDate: '2026-08-20',
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    expect(reloaded.subscriptions[0]).toMatchObject({
      active: false,
      startDate: '2026-08-20',
      nextChargeDate: '2026-09-20',
    })
    expect(
      reloaded.transactions.filter((transaction) => transaction.description === 'Netflix'),
    ).toEqual([])

    useMovementsStore().setSubscriptionActive(reloaded.subscriptions[0].id, true)
    const reactivated = await trip.reload()
    expect(reactivated.subscriptions[0]).toMatchObject({
      active: true,
      nextChargeDate: '2026-09-20',
    })
    expect(
      reactivated.transactions.filter((transaction) => transaction.description === 'Netflix'),
    ).toEqual([])

    vi.setSystemTime('2026-09-21T10:00:00Z')
    const afterCharge = await trip.reload()
    expect(
      afterCharge.transactions
        .filter((transaction) => transaction.description === 'Netflix')
        .map((transaction) => transaction.date),
    ).toEqual(['2026-09-20'])
    expect(afterCharge.subscriptions[0].nextChargeDate).toBe('2026-10-20')
  })

  describe('un cobro que vence con la app abierta', () => {
    const chargesOf = (state: State) =>
      state.transactions
        .filter((transaction) => transaction.description === 'Netflix')
        .map(({ date, amount }) => [date, amount])
        .toSorted()

    it('se apunta sin recargar, una sola vez', async () => {
      await createNetflix('2026-09-14')
      vi.setSystemTime('2026-09-15T10:00:00Z')
      await trip.syncStore.syncNow()

      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { state } = useFinancialStateStore()
      expect(chargesOf(state)).toEqual([['2026-09-14', 13.99]])
      expect(state.subscriptions[0].nextChargeDate).toBe('2026-10-14')

      expect(chargesOf(await trip.reload())).toEqual([['2026-09-14', 13.99]])
    })

    it.each([
      ['el importe', {}, '2026-08-31', '2026-10-31'],
      ['la frecuencia', { frequency: 'quarterly' as const }, '2026-08-31', '2026-12-31'],
      ['la fecha', { nextChargeDate: '2026-10-20' }, '2026-10-20', '2026-10-20'],
    ])(
      'al cambiar %s antes de que se apunte, no se pierde y lleva el importe de entonces',
      async (_, change, startDate, nextChargeDate) => {
        const { useMovementsStore } = await import('../../../../src/stores/movements')
        const { accountId, ocioId, subscription } = await createNetflix('2026-08-31')
        vi.setSystemTime('2026-10-01T10:00:00Z')
        expect(
          await useMovementsStore().updateSubscription(subscription.id, {
            name: 'Netflix',
            amount: 19.99,
            accountId,
            categoryId: ocioId,
            frequency: 'monthly',
            nextChargeDate: '2026-09-30',
            ...change,
          }),
        ).toBe(true)

        const reloaded = await trip.reload()
        expect(chargesOf(reloaded)).toEqual([['2026-09-30', 13.99]])
        expect(reloaded.subscriptions[0]).toMatchObject({
          amount: 19.99,
          startDate,
          nextChargeDate,
        })
      },
    )

    it('al pausarla antes de que se apunte, no se pierde y lo dice', async () => {
      const { useMovementsStore } = await import('../../../../src/stores/movements')
      const { subscription } = await createNetflix('2026-09-14')
      vi.setSystemTime('2026-09-15T10:00:00Z')
      const toast = document.createElement('div')
      toast.id = 'toast'
      document.body.append(toast)
      await useMovementsStore().setSubscriptionActive(subscription.id, false)
      expect(toast.textContent).toContain('Suscripción pausada y 1 gasto generado.')
      toast.remove()

      const reloaded = await trip.reload()
      expect(chargesOf(reloaded)).toEqual([['2026-09-14', 13.99]])
      expect(reloaded.subscriptions[0]).toMatchObject({
        active: false,
        nextChargeDate: '2026-10-14',
      })
    })

    it('al borrarla antes de que se apunte, queda el gasto sin ella y lo dice', async () => {
      const { useMovementsStore } = await import('../../../../src/stores/movements')
      const { subscription } = await createNetflix('2026-09-14')
      vi.setSystemTime('2026-09-15T10:00:00Z')
      const toast = document.createElement('div')
      toast.id = 'toast'
      document.body.append(toast)
      expect(await useMovementsStore().deleteSubscription(subscription.id)).toBe(true)
      expect(toast.textContent).toContain('Suscripción eliminada y 1 gasto generado.')
      toast.remove()

      const reloaded = await trip.reload()
      expect(chargesOf(reloaded)).toEqual([['2026-09-14', 13.99]])
      expect(reloaded.subscriptions).toEqual([])
    })
  })

  it('crear una suscripción guarda también el avance de otra vencida, y al arrancar no se cobra de nuevo', async () => {
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    const { accountId, ocioId, subscription } = await createNetflix('2026-09-14')

    // La pestaña sigue abierta al pasar la medianoche.
    vi.setSystemTime('2026-09-14T10:00:00Z')
    const sent = trip.commandBatches().length
    useMovementsStore().addSubscription({
      name: 'Spotify',
      amount: 9.99,
      accountId,
      categoryId: ocioId,
      frequency: 'monthly',
      firstChargeDate: '2026-09-20',
    })
    const spotify = useFinancialStateStore().subscriptions.find(({ name }) => name === 'Spotify')!
    const reloaded = await trip.reload()

    const commands = trip.commandBatches().slice(sent).flat()
    expect(commands).toHaveLength(3)
    expect(commands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'create',
          entityType: 'subscription',
          data: expect.objectContaining({ id: spotify.id }),
        }),
        expect.objectContaining({
          action: 'create',
          entityType: 'transaction',
          data: expect.objectContaining({ description: 'Netflix', date: '2026-09-14' }),
        }),
        expect.objectContaining({
          action: 'update',
          entityType: 'subscription',
          entityId: subscription.id,
          patch: expect.objectContaining({ nextChargeDate: '2026-10-14' }),
        }),
      ]),
    )
    for (const state of [reloaded, await trip.reload()]) {
      expect(state.transactions.map(({ date, description }) => [date, description])).toEqual([
        ['2026-09-14', 'Netflix'],
      ])
    }
  })

  it.each([null, '2026-09-12'])(
    'persists a migrated subscription charge generated during startup (next date: %s)',
    async (nextChargeDate) => {
      trip.cleanup()
      vi.setSystemTime('2026-09-11T10:00:00Z')
      trip = await startRoundTrip(async (db, userId) => {
        const accounts = await import('../../../../src/db/repositories/accounts')
        const subscriptions = await import('../../../../src/db/repositories/subscriptions')
        const account = await runWithDb(
          db,
          accounts.create(userId, {
            id: 'cuenta-netflix',
            name: 'Cuenta',
            kind: 'cash',
            currency: 'EUR',
            openingBalance: 0,
          }),
        )
        await runWithDb(
          db,
          subscriptions.create(userId, {
            name: 'Todoist',
            accountId: account.id,
            amount: 48,
            currency: 'EUR',
            frequency: 'yearly',
            startDate: '2025-09-12',
            nextChargeDate,
          }),
        )
      })

      await trip.reload()
      const subscriptionsRepository = await import('../../../../src/db/repositories/subscriptions')
      expect(
        (await runWithDb(trip.testDb.db, subscriptionsRepository.listByUser(trip.userId)))[0]
          .nextChargeDate,
      ).toBe('2026-09-12')
      vi.setSystemTime('2026-09-13T10:00:00Z')
      const reloaded = await trip.reload()
      expect(reloaded.subscriptions[0].nextChargeDate).toBe('2027-09-12')
      expect(reloaded.transactions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ description: 'Todoist', date: '2026-09-12', amount: 48 }),
        ]),
      )
      const secondReload = await trip.reload()
      expect(secondReload.transactions).toHaveLength(1)
      const transactionsRepository = await import('../../../../src/db/repositories/transactions')
      expect(
        await runWithDb(trip.testDb.db, transactionsRepository.listByUser(trip.userId)),
      ).toHaveLength(1)
    },
  )
})
