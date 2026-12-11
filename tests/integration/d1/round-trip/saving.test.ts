// @vitest-environment happy-dom
/**
 * Round trip for ahorro — a movement type with a destination cash account
 * (ADR 0007). The destination travels inside the movement's own command, so
 * it has to survive create, edit, a type change, recurring rules and pending
 * movements, and it must keep its account from being deleted.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runWithDb } from '../../../../src/db/database'
import { startRoundTrip, type RoundTrip } from './harness'

async function seed(trip: RoundTrip) {
  const { useSettingsStore } = await import('../../../../src/stores/settings')
  const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
  const financialState = useFinancialStateStore()
  const settings = useSettingsStore()
  const fondo = settings.addCategory('saving', 'Fondo de emergencia')!
  const ocio = settings.addCategory('expense', 'Ocio')!
  settings.addEntity('cash', 'Corriente', '1000')
  settings.addEntity('cash', 'Hucha', '0')
  settings.addEntity('investment', 'Broker', '0')
  const [origin, destination] = financialState.accounts.map((account) => account.id)
  const broker = financialState.investmentAccounts[0].id
  await trip.reload()
  return { origin, destination, broker, fondoId: fondo.id, ocioId: ocio.id }
}

/** The user creating the category in Configuración, which is what a goal needs first. */
async function createSavingCategory(trip: RoundTrip, name: string) {
  const { useSettingsStore } = await import('../../../../src/stores/settings')
  useSettingsStore().addCategory('saving', name)
  await trip.reload()
}

describe('round trip: ahorro', () => {
  let trip: RoundTrip
  let ids: { origin: string; destination: string; broker: string; fondoId: string; ocioId: string }

  beforeEach(async () => {
    trip = await startRoundTrip()
    ids = await seed(trip)
  })

  afterEach(() => {
    trip.cleanup()
    delete (window as Window & { __FINANCE_TODAY__?: string }).__FINANCE_TODAY__
  })

  async function addSaving(amount = 200) {
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    return useMovementsStore().addTransaction({
      date: '2026-09-12',
      month: 9,
      type: 'saving',
      accountId: ids.origin,
      destinationAccountId: ids.destination,
      categoryId: ids.fondoId,
      description: 'Ahorro',
      amount,
    })
  }

  it('keeps origin and destination of a saving after reload', async () => {
    expect(await addSaving()).toBe(true)

    const reloaded = await trip.reload()

    expect(reloaded.transactions[0]).toMatchObject({
      type: 'saving',
      accountId: ids.origin,
      destinationAccountId: ids.destination,
      amount: 200,
    })
  })

  it('rejects a saving to its own origin or to a non-cash account before queueing', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    const input = {
      date: '2026-09-12',
      month: 9 as const,
      type: 'saving' as const,
      accountId: ids.origin,
      categoryId: ids.fondoId,
      description: 'Ahorro',
      amount: 50,
    }

    expect(useMovementsStore().addTransaction({ ...input, destinationAccountId: ids.origin })).toBe(
      false,
    )
    expect(useMovementsStore().addTransaction({ ...input, destinationAccountId: ids.broker })).toBe(
      false,
    )
    expect((await trip.reload()).transactions).toHaveLength(0)
  })

  it('refuses a saving the server sees with the same origin and destination', async () => {
    await trip.asOtherDevice([
      {
        commandId: 'bad-saving',
        action: 'create',
        entityType: 'transaction',
        data: {
          id: 'bad-saving-tx',
          accountId: 'x',
          destinationAccountId: 'x',
          type: 'saving',
          date: '2026-09-12',
          amount: 10,
          currency: 'EUR',
        },
      },
    ])
    expect((await trip.reload()).transactions).toHaveLength(0)
  })

  it('drops the destination when a saving becomes an expense', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    await addSaving()
    const first = await trip.reload()

    useMovementsStore().saveEdit(first.transactions[0].id, {
      date: '2026-09-12',
      accountId: ids.origin,
      type: 'expense',
      categoryId: ids.ocioId,
      description: 'Ya no es ahorro',
      amount: '200',
    })

    const reloaded = await trip.reload()
    expect(reloaded.transactions[0].type).toBe('expense')
    expect(reloaded.transactions[0]).not.toHaveProperty('destinationAccountId')
  })

  it('changes the destination of an existing saving', async () => {
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    useSettingsStore().addEntity('cash', 'Otra', '0')
    const other = useFinancialStateStore().accounts.at(-1)!.id
    await trip.reload()
    await addSaving()
    const first = await trip.reload()

    useMovementsStore().saveEdit(first.transactions[0].id, {
      date: '2026-09-12',
      accountId: ids.origin,
      destinationAccountId: other,
      type: 'saving',
      categoryId: ids.fondoId,
      description: 'Ahorro',
      amount: '200',
    })

    const reloaded = await trip.reload()
    expect(reloaded.transactions[0].destinationAccountId).toBe(other)
  })

  it('creates the saving from a recurring rule and confirms its pending', async () => {
    Object.assign(window, { __FINANCE_TODAY__: '2026-10-01' })
    const { useRecurringStore } = await import('../../../../src/stores/recurring')
    const recurring = useRecurringStore()
    expect(
      await recurring.addRule({
        type: 'saving',
        accountId: ids.origin,
        destinationAccountId: ids.destination,
        categoryId: ids.fondoId,
        description: 'Ahorro mensual',
        amount: 100,
        frequency: 'monthly',
        interval: 1,
        startDate: '2026-10-01',
      }),
    ).toBe(true)

    const withPending = await trip.reload()
    expect(withPending.recurringRules[0]).toMatchObject({
      type: 'saving',
      destinationAccountId: ids.destination,
    })
    expect(withPending.pendingMovements[0]).toMatchObject({
      type: 'saving',
      destinationAccountId: ids.destination,
    })

    // A reloaded page has new stores; the pre-reload instance is gone.
    expect(
      (await useRecurringStore().confirmPending(withPending.pendingMovements[0].id)).accepted,
    ).toBe(true)
    const confirmed = await trip.reload()
    expect(confirmed.transactions[0]).toMatchObject({
      type: 'saving',
      accountId: ids.origin,
      destinationAccountId: ids.destination,
      amount: 100,
    })
  })

  it('blocks deleting an account that is the destination of a saving', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    await addSaving()
    await trip.reload()

    useSettingsStore().removeEntity(ids.destination)

    const reloaded = await trip.reload()
    expect(reloaded.accounts.map((account) => account.id)).toContain(ids.destination)
  })

  it('also refuses it on the server', async () => {
    await addSaving()
    await trip.reload()
    const accountsRepository = await import('../../../../src/db/repositories/accounts')
    const rows = await runWithDb(
      trip.testDb.db as never,
      accountsRepository.listByUser(trip.userId),
    )
    const hucha = rows.find((row) => row.name === 'Hucha')!

    await expect(
      runWithDb(trip.testDb.db as never, accountsRepository.remove(trip.userId, hucha.id)),
    ).rejects.toThrow(/tiene movimientos/i)
  })

  it('does not mix savings goals into the fixed wealth goals', async () => {
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    await createSavingCategory(trip, 'Fondo de emergencia')
    useGoalsStore().addSavingGoal({
      name: 'Colchón',
      categoryId: ids.fondoId,
      targetAmount: 1000,
    })
    const reloaded = await trip.reload()
    // One collection by id (#612): the savings goal is the only goal stored,
    // and no wealth slot is invented for it.
    expect(reloaded.goals).toHaveLength(1)
    expect(reloaded.goals[0]).toMatchObject({ name: 'Colchón', categoryId: ids.fondoId })
    expect(reloaded.goals[0].key).toBe(`saving:${reloaded.goals[0].id}`)
    const goalsRepository = await import('../../../../src/db/repositories/goals')
    const stored = await runWithDb(trip.testDb.db as never, goalsRepository.listByUser(trip.userId))
    expect(stored.map((row) => row.id)).toEqual([reloaded.goals[0].id])
  })

  it('refuses a goal whose category is not a saving category on the server', async () => {
    const goalsRepository = await import('../../../../src/db/repositories/goals')
    const accountsRepository = await import('../../../../src/db/repositories/accounts')
    const db = trip.testDb.db as never
    const expense = await runWithDb(
      db,
      accountsRepository.createCategory(trip.userId, {
        name: 'Comida',
        kind: 'expense',
      }),
    )

    await expect(
      runWithDb(
        db,
        goalsRepository.create(trip.userId, {
          key: 'saving:x',
          categoryId: expense.id,
          name: 'No',
          targetAmount: 10,
          currency: 'EUR',
        }),
      ),
    ).rejects.toThrow(/categoría de ahorro/)
  })

  it('keeps a category from being removed while a savings goal uses it', async () => {
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    await createSavingCategory(trip, 'Fondo de emergencia')
    useGoalsStore().addSavingGoal({
      name: 'Colchón',
      categoryId: ids.fondoId,
      targetAmount: 1000,
    })
    await trip.reload()

    useSettingsStore().removeCategory(ids.fondoId)

    const reloaded = await trip.reload()
    expect(reloaded.categories.map((c) => c.name)).toContain('Fondo de emergencia')
  })

  it('keeps a savings goal edit and its deletion through sync', async () => {
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    await createSavingCategory(trip, 'Fondo de emergencia')
    expect(
      useGoalsStore().addSavingGoal({
        name: 'Colchón',
        categoryId: ids.fondoId,
        targetAmount: 1000,
      }),
    ).toBe(true)
    const created = await trip.reload()
    const id = created.goals[0].id

    useGoalsStore().updateSavingGoal(id, {
      name: 'Colchón de dos meses',
      categoryId: ids.fondoId,
      targetAmount: 2400,
    })
    const edited = await trip.reload()
    expect(edited.goals).toMatchObject([
      { name: 'Colchón de dos meses', categoryId: ids.fondoId, targetAmount: 2400 },
    ])

    useGoalsStore().removeSavingGoal(id)
    const removed = await trip.reload()
    expect(removed.goals).toHaveLength(0)
  })

  it('keeps the deadline and the monthly amount of a savings goal through sync', async () => {
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    await createSavingCategory(trip, 'Fondo de emergencia')
    useGoalsStore().addSavingGoal({
      name: 'Viaje a Japón',
      categoryId: ids.fondoId,
      targetAmount: 4500,
      targetYear: 2027,
      targetMonth: 3,
      monthlyAmount: 250,
    })
    const created = await trip.reload()
    expect(created.goals).toMatchObject([
      { name: 'Viaje a Japón', targetYear: 2027, targetMonth: 3, monthlyAmount: 250 },
    ])
    const id = created.goals[0].id

    useGoalsStore().setSavingGoalMonthlyAmounts({ [id]: 310.5 })
    expect((await trip.reload()).goals[0].monthlyAmount).toBe(310.5)

    // An edit that does not carry the plan (an older client) keeps it.
    useGoalsStore().updateSavingGoal(id, {
      name: 'Japón',
      categoryId: ids.fondoId,
      targetAmount: 5000,
    })
    expect((await trip.reload()).goals).toMatchObject([
      { name: 'Japón', targetAmount: 5000, targetYear: 2027, targetMonth: 3, monthlyAmount: 310.5 },
    ])
  })

  it('creates a savings goal together with a saving category of its own', async () => {
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    expect(
      useGoalsStore().addSavingGoal({
        name: 'Viaje a Islandia',
        categoryId: null,
        newCategoryName: 'Viaje a Islandia',
        targetAmount: 3600,
      }),
    ).toBe(true)

    const reloaded = await trip.reload()
    const islandia = reloaded.categories.filter((c) => c.name === 'Viaje a Islandia')
    expect(islandia).toHaveLength(1)
    expect(reloaded.goals).toMatchObject([
      { name: 'Viaje a Islandia', categoryId: islandia[0].id, targetAmount: 3600 },
    ])
  })

  it('un fallo al guardar un objetivo de ahorro se muestra al usuario y no se guarda nada', async () => {
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
    const toast = document.createElement('div')
    toast.id = 'toast'
    document.body.append(toast)
    try {
      await createSavingCategory(trip, 'Fondo de emergencia')
      // Una categoría que está en el estado local pero cuyo alta nunca llegó
      // al servidor: el objetivo no puede guardarse contra ella.
      useFinancialStateStore().commitState((draft) => {
        draft.categories.push({
          id: 'categoria-fantasma',
          kind: 'saving',
          name: 'Fantasma',
          sortOrder: 99,
        })
      })
      expect(
        useGoalsStore().addSavingGoal({
          name: 'Colchón',
          categoryId: 'categoria-fantasma',
          targetAmount: 1000,
        }),
      ).toBe(true)

      const reloaded = await trip.reload()
      expect(toast.textContent).toContain('No se pudo guardar')
      expect(reloaded.goals).toHaveLength(0)
    } finally {
      toast.remove()
    }
  })

  it('refuses a saving rule or pending without a destination on the server', async () => {
    const rulesRepository = await import('../../../../src/db/repositories/recurring-rules')
    const pendingRepository = await import('../../../../src/db/repositories/pending-movements')
    const accountsRepository = await import('../../../../src/db/repositories/accounts')
    const db = trip.testDb.db as never
    const rows = await runWithDb(db, accountsRepository.listByUser(trip.userId))
    const origin = rows.find((row) => row.name === 'Corriente')!
    const destination = rows.find((row) => row.name === 'Hucha')!

    await expect(
      runWithDb(
        db,
        rulesRepository.create(trip.userId, {
          name: 'Ahorro sin destino',
          type: 'saving',
          accountId: origin.id,
          amount: 100,
          currency: 'EUR',
          frequency: 'monthly',
        }),
      ),
    ).rejects.toThrow(/cuenta destino/)

    const rule = await runWithDb(
      db,
      rulesRepository.create(trip.userId, {
        name: 'Ahorro mensual',
        type: 'saving',
        accountId: origin.id,
        destinationAccountId: destination.id,
        amount: 100,
        currency: 'EUR',
        frequency: 'monthly',
      }),
    )

    await expect(
      runWithDb(
        db,
        pendingRepository.create(trip.userId, {
          recurringRuleId: rule.id,
          type: 'saving',
          accountId: origin.id,
          amount: 100,
          currency: 'EUR',
          dueDate: '2026-10-01',
        }),
      ),
    ).rejects.toThrow(/cuenta destino/)

    await expect(
      runWithDb(db, rulesRepository.update(trip.userId, rule.id, { destinationAccountId: null })),
    ).rejects.toThrow(/cuenta destino/)
  })
})
