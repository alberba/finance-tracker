// @vitest-environment happy-dom
/**
 * Round trip for Presupuesto and categorías — audit §4.4 (legacyId without a
 * year), §4.5 (month off-by-one, December lost) and §4.7 (category legacyId
 * mismatch leaking `categoryId: null` into everything).
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'

/** Seeds categories the way the v1 migration writes them: `legacyId = name`. */
async function seedMigratedCategory(db: RoundTrip['testDb']['db'], userId: string, name: string) {
  const accountsRepository = await import('../../../../src/db/repositories/accounts')
  return runWithDb(
    db,
    accountsRepository.createCategory(userId, { name, kind: 'expense', legacyId: name }),
  )
}

describe('round trip: presupuesto y categorías', () => {
  let trip: RoundTrip

  afterEach(() => {
    trip.cleanup()
  })

  describe('con categorías migradas', () => {
    beforeEach(async () => {
      trip = await startRoundTrip(async (db, userId) => {
        await seedMigratedCategory(db, userId, 'Comida')
      })
      const state = await trip.reload()
      expect(state.categories.map((c) => c.name)).toContain('Comida')
    })

    it('does not duplicate a migrated category when it is first referenced (§4.7)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const comidaId = useFinancialStateStore().state.categories.find(
        (c) => c.name === 'Comida',
      )!.id
      useBudgetStore().updateBudgetValue('expense', comidaId, 1, 300)
      await trip.reload()

      const accountsRepository = await import('../../../../src/db/repositories/accounts')
      const categories = await runWithDb(
        trip.testDb.db,
        accountsRepository.listCategoriesByUser(trip.userId),
      )
      expect(categories.filter((category) => category.name === 'Comida')).toHaveLength(1)
    })

    it('keeps the first budget edit of a cell (§4.7)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const comidaId = useFinancialStateStore().state.categories.find(
        (c) => c.name === 'Comida',
      )!.id
      useBudgetStore().updateBudgetValue('expense', comidaId, 1, 300)

      const reloaded = await trip.reload()

      expect(reloaded.budget.expense[comidaId]?.[0]).toBe(300)
    })
  })

  describe('sin datos migrados', () => {
    let ocioId: string
    beforeEach(async () => {
      trip = await startRoundTrip()
      const { useSettingsStore } = await import('../../../../src/stores/settings')
      ocioId = useSettingsStore().addCategory('expense', 'Ocio')!.id
      await trip.reload()
    })

    it('reads a budget amount back in the month the user typed it in (§4.5)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      // Enero — index 0 in the UI's 12-slot array.
      useBudgetStore().updateBudgetValue('expense', ocioId, 1, 120)
      await trip.reload()
      useBudgetStore().updateBudgetValue('expense', ocioId, 1, 120)

      const reloaded = await trip.reload()

      expect(reloaded.budget.expense[ocioId]?.[0]).toBe(120)
      expect(reloaded.budget.expense[ocioId]?.[1]).toBe(0)
    })

    it('does not lose December (§4.5)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      useBudgetStore().updateBudgetValue('expense', ocioId, 12, 500)
      await trip.reload()
      useBudgetStore().updateBudgetValue('expense', ocioId, 12, 500)

      const reloaded = await trip.reload()

      expect(reloaded.budget.expense[ocioId]?.[11]).toBe(500)
    })

    it("does not overwrite last year's amount when editing this year's (§4.4)", async () => {
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const budget = useBudgetStore()
      const financialState = useFinancialStateStore()

      financialState.commitState((draft) => {
        draft.year = 2025
      })
      budget.updateBudgetValue('expense', ocioId, 1, 100)
      await trip.reload()

      useFinancialStateStore().commitState((draft) => {
        draft.year = 2026
      })
      useBudgetStore().updateBudgetValue('expense', ocioId, 1, 250)
      await trip.reload()

      const budgetEntriesRepository = await import('../../../../src/db/repositories/budget-entries')
      const entries = await runWithDb(
        trip.testDb.db,
        budgetEntriesRepository.listByUser(trip.userId),
      )
      expect(entries.map((entry) => ({ year: entry.year, amount: entry.amount }))).toEqual(
        expect.arrayContaining([
          { year: 2025, amount: 100 },
          { year: 2026, amount: 250 },
        ]),
      )
    })

    it("shows each year's plan with only its own cells after reload (§4.4)", async () => {
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      // The rebooted client starts on the current calendar year; the other
      // cell lives in the year before it.
      const currentYear = new Date().getFullYear()
      const previousYear = currentYear - 1

      useFinancialStateStore().commitState((draft) => {
        draft.year = previousYear
      })
      useBudgetStore().updateBudgetValue('expense', ocioId, 1, 100)

      const reloadedWithoutCurrentCell = await trip.reload()
      expect(reloadedWithoutCurrentCell.year).toBe(currentYear)
      // No cell was saved for the active year yet: last year's amount must not leak in.
      expect(reloadedWithoutCurrentCell.budget.expense[ocioId]?.[0]).toBe(0)

      // Switching the active year in the app swaps in that year's own plan.
      useFinancialStateStore().commitState((draft) => {
        draft.year = previousYear
      })
      expect(useFinancialStateStore().state.budget.expense[ocioId]?.[0]).toBe(100)
      useFinancialStateStore().commitState((draft) => {
        draft.year = currentYear
      })
      expect(useFinancialStateStore().state.budget.expense[ocioId]?.[0]).toBe(0)

      useBudgetStore().updateBudgetValue('expense', ocioId, 1, 250)
      const reloaded = await trip.reload()
      expect(reloaded.budget.expense[ocioId]?.[0]).toBe(250)

      useFinancialStateStore().commitState((draft) => {
        draft.year = previousYear
      })
      expect(useFinancialStateStore().state.budget.expense[ocioId]?.[0]).toBe(100)
    })

    it('keeps both cells when two are edited back-to-back for a category that has never synced (§4.7)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const budget = useBudgetStore()

      // Neither call awaits the other — this is what filling in January then
      // February looks like before either edit's category-create has synced.
      budget.updateBudgetValue('expense', ocioId, 1, 120)
      budget.updateBudgetValue('expense', ocioId, 2, 80)

      const reloaded = await trip.reload()

      expect(reloaded.budget.expense[ocioId]?.[0]).toBe(120)
      expect(reloaded.budget.expense[ocioId]?.[1]).toBe(80)
    })
  })
})
