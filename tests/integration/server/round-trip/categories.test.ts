// @vitest-environment happy-dom
/**
 * Round trip for categories by id (#607): renaming a category keeps its id
 * and everything hanging off it (movements, budget cells, saving goals),
 * and reordering is one intention that persists.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runWithDb } from '../../../../src/db/database'
import * as accounts from '../../../../src/db/repositories/accounts'
import { startRoundTrip, type RoundTrip } from './harness'
import { operationDefaults } from '../../../../src/domain/investment/operation-defaults'
import { accountsOfKind } from '../../../../src/domain/accounts/accounts'
import { categoriesOfKind } from '../../../../src/domain/categories/categories'
import { plannedAmount } from '../../../../src/domain/budget/cells'

describe('round trip: categorías por id', () => {
  let trip: RoundTrip

  beforeEach(async () => {
    trip = await startRoundTrip()
  })

  afterEach(() => {
    trip.cleanup()
  })

  it('renaming a category keeps its id in movements, budget and goals', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useMovementsStore } = await import('../../../../src/stores/movements')
    const { useBudgetStore } = await import('../../../../src/stores/budget')
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')

    const settings = useSettingsStore()
    settings.addEntity('cash', 'Revolut', '100')
    const accountId = useFinancialStateStore().state.accounts[0].id
    const expense = await settings.addCategory('expense', 'Ocio')
    const saving = await settings.addCategory('saving', 'Colchón')
    expect(expense).not.toBeNull()
    expect(saving).not.toBeNull()

    useMovementsStore().addTransaction({
      date: '2026-01-10',
      month: 1,
      type: 'expense',
      accountId,
      categoryId: expense!.id,
      description: 'Cine',
      amount: 12,
    })
    const budgetYear = useFinancialStateStore().state.year
    useBudgetStore().updateBudgetValue(expense!.id, budgetYear, 1, 100)
    expect(
      await useGoalsStore().addSavingGoal({
        name: 'Viaje',
        categoryId: saving!.id,
        targetAmount: 500,
      }),
    ).toBe(true)

    const before = await trip.reload()
    const txBefore = before.transactions.find((tx) => tx.description === 'Cine')
    expect(txBefore?.categoryId).toBe(expense!.id)
    expect(plannedAmount(before.budgetCells, expense!.id, budgetYear, 1)).toBe(100)
    expect(before.goals[0]?.categoryId).toBe(saving!.id)

    // Reboot left a fresh Pinia: re-import the stores against it.
    const freshSettings = (await import('../../../../src/stores/settings')).useSettingsStore()
    expect(await freshSettings.renameCategory(expense!.id, 'Tiempo libre')).toBe(true)
    expect(await freshSettings.renameCategory(saving!.id, 'Colchón de emergencia')).toBe(true)

    const reloaded = await trip.reload()
    const renamed = categoriesOfKind(reloaded.categories, 'expense').find(
      (category) => category.id === expense!.id,
    )
    expect(renamed?.name).toBe('Tiempo libre')
    expect(reloaded.transactions.find((tx) => tx.description === 'Cine')?.categoryId).toBe(
      expense!.id,
    )
    expect(plannedAmount(reloaded.budgetCells, expense!.id, budgetYear, 1)).toBe(100)
    expect(reloaded.goals[0]?.categoryId).toBe(saving!.id)
    expect(
      categoriesOfKind(reloaded.categories, 'saving').find((category) => category.id === saving!.id)
        ?.name,
    ).toBe('Colchón de emergencia')
  })

  it.each([
    [
      'un objetivo',
      'saving' as const,
      async () => {
        const { useGoalsStore } = await import('../../../../src/stores/goals')
        const goal = { name: 'Viaje', categoryId: null, targetAmount: 1200 }
        await useGoalsStore().addSavingGoal({ ...goal, newCategoryName: ' viaje ' })
      },
    ],
    [
      'una regla',
      'expense' as const,
      async () => {
        const { useRecurringStore } = await import('../../../../src/stores/recurring')
        const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
        await useRecurringStore().addRule({
          type: 'expense',
          accountId: useFinancialStateStore().state.accounts[0].id,
          categoryId: null,
          newCategoryName: ' viaje ',
          description: 'Viaje',
          amount: 700,
          frequency: 'monthly',
          interval: 1,
          startDate: '2099-01-01',
        })
      },
    ],
    [
      'una cuenta de inversión',
      'investment' as const,
      async () => {
        const { useSettingsStore } = await import('../../../../src/stores/settings')
        await useSettingsStore().addEntity('investment', 'viaje', '0')
      },
    ],
  ])('%s usa la categoría que solo cambia en mayúsculas o espacios', async (_, kind, create) => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    await useSettingsStore().addEntity('cash', 'Banco', '100')
    const { id } = (await useSettingsStore().addCategory(kind, 'Viaje'))!

    await create()

    const state = await trip.reload()
    expect(state.categories.map(({ name }) => name)).toEqual(['Viaje'])
    const purchases = accountsOfKind(state.accounts, 'investment').map((account) =>
      operationDefaults(state, account, undefined),
    )
    expect(
      [...state.goals, ...state.recurringRules, ...purchases].map(({ categoryId }) => categoryId),
    ).toEqual([id])
  })

  it.each([
    ['旅行 2027', '結婚 2027'],
    ['Boda 🎂', 'Boda 💍'],
    ['Tú', 'Té'],
    ['Bonos $', 'Bonos €'],
    ['Ocio +', 'Ocio'],
  ])('un objetivo «%s» no acaba en la categoría «%s»', async (name, existing) => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const { useGoalsStore } = await import('../../../../src/stores/goals')
    await useSettingsStore().addCategory('saving', existing)

    const goal = { name, categoryId: null, targetAmount: 1200 }
    await useGoalsStore().addSavingGoal({ ...goal, newCategoryName: name })

    const { categories, goals } = await trip.reload()
    expect(categories.find(({ id }) => id === goals[0].categoryId)?.name).toBe(name)
  })

  it('dos categorías que ya se repetían se pueden cambiar y eliminar', async () => {
    for (const name of ['Viaje', 'viaje']) {
      await runWithDb(
        trip.testDb.db,
        accounts.createCategory(trip.userId, { id: name, name, kind: 'saving' }),
      )
    }
    await trip.reload()
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const settings = useSettingsStore()

    // Saving only its emoji sends the name it already has.
    expect(await settings.renameCategory('viaje', 'viaje')).toBe(true)
    expect(await settings.renameCategory('viaje', 'Escapada')).toBe(true)
    expect(await settings.removeCategory('Viaje')).toBe(true)

    const { categories } = await trip.reload()
    expect(categories.map(({ id, name }) => [id, name])).toEqual([['viaje', 'Escapada']])
  })

  describe('un cambio justo después del alta llega al servidor', () => {
    const CREATE = (commands: unknown[]) =>
      commands.some((command) => (command as { action: string }).action === 'create')

    /** Leaves the new row without a version in the state, the moment the person acts. */
    const MOMENTS = {
      'con el alta en camino': async (add: () => void, act: () => void) => {
        const gate = trip.holdSync(CREATE)
        add()
        await gate.entered
        act()
        await new Promise((resolve) => setTimeout(resolve, 20))
        gate.release()
      },
      'con la respuesta del alta perdida': async (add: () => void, act: () => void) => {
        trip.loseNextResponse()
        add()
        await vi.waitFor(() => expect(trip.syncStore.syncStatus).toBe('error'))
        act()
        await new Promise((resolve) => setTimeout(resolve, 20))
      },
      'con el alta aceptada y sin releer': async (add: () => void, act: () => void) => {
        trip.failChangesAfterNextSync()
        add()
        await vi.waitFor(async () => {
          expect(trip.commandBatches().some(CREATE)).toBe(true)
          expect(await trip.pending()).toHaveLength(0)
        })
        act()
        await new Promise((resolve) => setTimeout(resolve, 20))
        trip.setChangesFailing(false)
      },
    }
    const moments = Object.entries(MOMENTS)

    async function openSettings() {
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      useSettingsStore().addCategory('expense', 'Ocio')
      await trip.reload()
      return (await import('../../../../src/stores/settings')).useSettingsStore()
    }

    /** Does not wait for it to be saved: what comes next has to work while it is on its way. */
    function addPets(settings: Awaited<ReturnType<typeof openSettings>>): string {
      void settings.addCategory('expense', 'Mascotas')
      return settings.viewModel.expenseCategories.find(({ name }) => name === 'Mascotas')!.id
    }

    it.each(moments)('eliminarla, %s', async (_moment, during) => {
      const settings = await openSettings()
      let id = ''
      await during(
        () => (id = addPets(settings)),
        () => settings.removeCategory(id),
      )

      const { categories } = await trip.reload()
      expect(categories.map(({ name }) => name)).toEqual(['Ocio'])
    })

    it.each(moments)('corregir una celda de presupuesto, %s', async (_moment, during) => {
      await openSettings()
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { categories, year } = useFinancialStateStore().state
      const budget = useBudgetStore()
      await during(
        () => budget.updateBudgetValue(categories[0]!.id, year, 1, 100),
        () => budget.updateBudgetValue(categories[0]!.id, year, 1, 150),
      )

      const { budgetCells } = await trip.reload()
      expect(plannedAmount(budgetCells, categories[0]!.id, year, 1)).toBe(150)
    })
  })
})
