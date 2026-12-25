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
  const fondo = (await settings.addCategory('saving', 'Fondo de emergencia'))!
  const ocio = (await settings.addCategory('expense', 'Ocio'))!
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
      await useGoalsStore().addSavingGoal({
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
      await useGoalsStore().addSavingGoal({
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
})
