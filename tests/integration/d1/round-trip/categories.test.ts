// @vitest-environment happy-dom
/**
 * Round trip for categories by id (#607): renaming a category keeps its id
 * and everything hanging off it (movements, budget cells, saving goals),
 * and reordering is one intention that persists.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { categoriesOfKind } from '../../../../src/lib/categories'
import { plannedAmount } from '../../../../src/lib/budget-cells'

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
    const expense = settings.addCategory('expense', 'Ocio')
    const saving = settings.addCategory('saving', 'Colchón')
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
      useGoalsStore().addSavingGoal({
        name: 'Viaje',
        categoryId: saving!.id,
        targetAmount: 500,
      }),
    ).toBe(true)

    const before = await trip.reload()
    const txBefore = before.transactions.find((tx) => tx.description === 'Cine')
    expect(txBefore?.categoryId).toBe(expense!.id)
    expect(plannedAmount(before.budgetCells, expense!.id, budgetYear, 1)).toBe(100)
    expect(before.savingGoals[0]?.categoryId).toBe(saving!.id)

    // Reboot left a fresh Pinia: re-import the stores against it.
    const freshSettings = (await import('../../../../src/stores/settings')).useSettingsStore()
    expect(freshSettings.renameCategory(expense!.id, 'Tiempo libre')).toBe(true)
    expect(freshSettings.renameCategory(saving!.id, 'Colchón de emergencia')).toBe(true)

    const reloaded = await trip.reload()
    const renamed = categoriesOfKind(reloaded.categories, 'expense').find(
      (category) => category.id === expense!.id,
    )
    expect(renamed?.name).toBe('Tiempo libre')
    expect(reloaded.transactions.find((tx) => tx.description === 'Cine')?.categoryId).toBe(
      expense!.id,
    )
    expect(plannedAmount(reloaded.budgetCells, expense!.id, budgetYear, 1)).toBe(100)
    expect(reloaded.savingGoals[0]?.categoryId).toBe(saving!.id)
    expect(
      categoriesOfKind(reloaded.categories, 'saving').find((category) => category.id === saving!.id)
        ?.name,
    ).toBe('Colchón de emergencia')
  })

  it('reordering categories persists their new order', async () => {
    const { useSettingsStore } = await import('../../../../src/stores/settings')
    const settings = useSettingsStore()
    settings.addCategory('expense', 'Ocio')
    const transporte = settings.addCategory('expense', 'Transporte')
    await trip.reload()

    const freshSettings = (await import('../../../../src/stores/settings')).useSettingsStore()
    freshSettings.reorderCategory('expense', transporte!.id, 'up')

    const reloaded = await trip.reload()
    expect(
      categoriesOfKind(reloaded.categories, 'expense').map((category) => category.name),
    ).toEqual(['Transporte', 'Ocio'])
  })
})
