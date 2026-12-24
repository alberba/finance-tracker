// @vitest-environment happy-dom
/**
 * Round trip for Presupuesto y categorías — audit §4.4 (an identity without
 * a year), §4.5 (month off-by-one, December lost) and §4.7 (a category
 * identity mismatch leaking `categoryId: null` into everything).
 *
 * Since #609 the budget is stored as cells addressed by (categoryId, year,
 * month) — the server's natural key — and each year's 12-month plan is a
 * derived reading, never a stored array. Editing a cell
 * carries its year explicitly, so it does not depend on the active year.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'
import { plannedAmount } from '../../../../src/lib/budget-cells'

/** Seeds a category the way older production rows were written: id from its name. */
async function seedCategory(db: RoundTrip['testDb']['db'], userId: string, name: string) {
  const accountsRepository = await import('../../../../src/db/repositories/accounts')
  return runWithDb(
    db,
    accountsRepository.createCategory(userId, { id: name, name, kind: 'expense' }),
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
        await seedCategory(db, userId, 'Comida')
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
      const year = useFinancialStateStore().state.year
      useBudgetStore().updateBudgetValue(comidaId, year, 1, 300)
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
      const year = useFinancialStateStore().state.year
      useBudgetStore().updateBudgetValue(comidaId, year, 1, 300)

      const reloaded = await trip.reload()

      expect(plannedAmount(reloaded.budgetCells, comidaId, year, 1)).toBe(300)
    })

    it('dos cambios seguidos en una celda nueva conservan el último', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { categories, year } = useFinancialStateStore().state
      useBudgetStore().updateBudgetValue(categories[0]!.id, year, 1, 100)
      useBudgetStore().updateBudgetValue(categories[0]!.id, year, 1, 150)

      const { budgetCells } = await trip.reload()
      expect(plannedAmount(budgetCells, categories[0]!.id, year, 1)).toBe(150)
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
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const year = useFinancialStateStore().state.year
      // Enero, month 1 in every layer (ADR 0008).
      useBudgetStore().updateBudgetValue(ocioId, year, 1, 120)
      await trip.reload()
      useBudgetStore().updateBudgetValue(ocioId, year, 1, 120)

      const reloaded = await trip.reload()

      expect(plannedAmount(reloaded.budgetCells, ocioId, year, 1)).toBe(120)
      expect(plannedAmount(reloaded.budgetCells, ocioId, year, 2)).toBe(0)
      // The round trip checks the server id, not the category name.
      expect(reloaded.budgetCells).toContainEqual(
        expect.objectContaining({ categoryId: ocioId, year, month: 1, amount: 120 }),
      )
    })

    it('does not lose December (§4.5)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const year = useFinancialStateStore().state.year
      useBudgetStore().updateBudgetValue(ocioId, year, 12, 500)
      await trip.reload()
      useBudgetStore().updateBudgetValue(ocioId, year, 12, 500)

      const reloaded = await trip.reload()

      expect(plannedAmount(reloaded.budgetCells, ocioId, year, 12)).toBe(500)
    })

    it("does not overwrite last year's amount when editing this year's (§4.4)", async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      useBudgetStore().updateBudgetValue(ocioId, 2025, 1, 100)
      await trip.reload()

      useBudgetStore().updateBudgetValue(ocioId, 2026, 1, 250)
      await trip.reload()

      const budgetEntriesRepository = await import('../../../../src/db/repositories/budget-entries')
      const entries = await runWithDb(
        trip.testDb.db,
        budgetEntriesRepository.listByUser(trip.userId),
      )
      expect(
        entries.map((entry) => ({
          categoryId: entry.categoryId,
          year: entry.year,
          month: entry.month,
          amount: entry.amount,
        })),
      ).toEqual(
        expect.arrayContaining([
          { categoryId: ocioId, year: 2025, month: 1, amount: 100 },
          { categoryId: ocioId, year: 2026, month: 1, amount: 250 },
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

      useBudgetStore().updateBudgetValue(ocioId, previousYear, 1, 100)

      const reloadedWithoutCurrentCell = await trip.reload()
      expect(reloadedWithoutCurrentCell.year).toBe(currentYear)
      // No cell was saved for the active year yet: last year's amount must not leak in.
      expect(plannedAmount(reloadedWithoutCurrentCell.budgetCells, ocioId, currentYear, 1)).toBe(0)

      // Switching the active year does not move cells between years: the
      // collection is the same, and each year's derived plan reads its own.
      const cellsBeforeSwitch = useFinancialStateStore().state.budgetCells
      useFinancialStateStore().commitState((draft) => {
        draft.year = previousYear
      })
      expect(useFinancialStateStore().state.budgetCells).toEqual(cellsBeforeSwitch)
      useFinancialStateStore().commitState((draft) => {
        draft.year = currentYear
      })
      expect(
        plannedAmount(useFinancialStateStore().state.budgetCells, ocioId, currentYear, 1),
      ).toBe(0)

      useBudgetStore().updateBudgetValue(ocioId, currentYear, 1, 250)
      const reloaded = await trip.reload()
      expect(plannedAmount(reloaded.budgetCells, ocioId, currentYear, 1)).toBe(250)

      useFinancialStateStore().commitState((draft) => {
        draft.year = previousYear
      })
      expect(
        plannedAmount(useFinancialStateStore().state.budgetCells, ocioId, previousYear, 1),
      ).toBe(100)
    })

    it('edits another year’s cell without depending on the active year (#609)', async () => {
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const otherYear = 2031
      expect(useFinancialStateStore().state.year).not.toBe(otherYear)

      useBudgetStore().updateBudgetValue(ocioId, otherYear, 3, 175)

      const reloaded = await trip.reload()
      expect(plannedAmount(reloaded.budgetCells, ocioId, otherYear, 3)).toBe(175)
    })

    it('keeps both cells when two are edited back-to-back for a category that has never synced (§4.7)', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
      const budget = useBudgetStore()
      const year = useFinancialStateStore().state.year

      // Neither call awaits the other — this is what filling in January then
      // February looks like before either edit's category-create has synced.
      budget.updateBudgetValue(ocioId, year, 1, 120)
      budget.updateBudgetValue(ocioId, year, 2, 80)

      const reloaded = await trip.reload()

      expect(plannedAmount(reloaded.budgetCells, ocioId, year, 1)).toBe(120)
      expect(plannedAmount(reloaded.budgetCells, ocioId, year, 2)).toBe(80)
    })
  })
})
