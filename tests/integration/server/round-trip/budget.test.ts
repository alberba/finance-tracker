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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActivePinia, setActivePinia } from 'pinia'
import { createTestPinia } from '../../../helpers/pinia'
import { startRoundTrip, type RoundTrip } from './harness'
import { runWithDb } from '../../../../src/db/database'
import { plannedAmount } from '../../../../src/lib/budget-cells'
import { ALL_MONTHS } from '../../../../src/lib/month'
import type { State } from '../../../../src/scripts/types'
import { wealthSnapshotOf } from '../../../../src/lib/wealth-snapshots'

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
      ocioId = (await useSettingsStore().addCategory('expense', 'Ocio'))!.id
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

  describe('dos dispositivos sin haberse sincronizado', () => {
    const YEAR = 2026
    const MONTH = 3
    let notice: HTMLElement

    beforeEach(async () => {
      trip = await startRoundTrip(async (db, userId) => {
        await seedCategory(db, userId, 'Comida')
        const accountsRepository = await import('../../../../src/db/repositories/accounts')
        await runWithDb(
          db,
          accountsRepository.create(userId, {
            id: 'banco',
            name: 'Banco',
            kind: 'cash',
            currency: 'EUR',
            openingBalance: 0,
          }),
        )
      })
      notice = document.createElement('div')
      notice.id = 'toast'
      document.body.append(notice)
    })

    afterEach(() => notice.remove())

    const otherDevice = (entityType: string, data: Record<string, unknown>) =>
      trip.asOtherDevice([
        {
          commandId: `otro-${entityType}`,
          action: 'create',
          entityType,
          data: { id: 'otro', year: YEAR, month: MONTH, ...data },
        },
      ])
    const otherCell = () =>
      otherDevice('budgetEntry', { categoryId: 'Comida', amount: 200, currency: 'EUR' })
    const otherSnapshot = () =>
      otherDevice('wealthSnapshot', {
        snapshotDate: '2026-03-01',
        balances: [{ accountId: 'banco', balance: 1000, currency: 'EUR' }],
      })

    /** Hace un alta cuya respuesta se pierde: queda en la cola, quizá ya aplicada. */
    async function sendAndLoseResponse(change: () => void) {
      const gate = trip.holdSync()
      trip.loseNextResponse()
      change()
      await gate.entered
      return gate.release
    }
    const queued = (count: number) =>
      vi.waitFor(async () => expect(await trip.pending()).toHaveLength(count))

    it('el importe puesto sin conexión se aplica a la celda que creó el otro', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      trip.setOffline(true)
      useBudgetStore().updateBudgetValue('Comida', YEAR, MONTH, 350)
      await queued(1)
      await otherCell()
      trip.setOffline(false)

      expect((await trip.reload()).budgetCells).toMatchObject([{ id: 'otro', amount: 350 }])
      expect(notice.textContent).toContain('se ha aplicado sobre una versión más reciente')
    })

    it('la edición encolada tras el alta llega a la celda del otro', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      await otherCell()
      const release = await sendAndLoseResponse(() =>
        useBudgetStore().updateBudgetValue('Comida', YEAR, MONTH, 350),
      )
      useBudgetStore().updateBudgetValue('Comida', YEAR, MONTH, 400)
      await queued(2)
      release()

      expect((await trip.reload()).budgetCells).toMatchObject([{ id: 'otro', amount: 400 }])
      expect(notice.textContent).toContain('se ha aplicado sobre una versión más reciente')
    })

    describe('al copiar un plan', () => {
      const plan = ALL_MONTHS.map(() => 350)
      /** What the twelve months hold when March is `march`. */
      const withMarch = (amount: number, march: number) =>
        ALL_MONTHS.map((month) => (month === MONTH ? march : amount))
      const amounts = (state: State) =>
        ALL_MONTHS.map((month) => plannedAmount(state.budgetCells, 'Comida', YEAR, month))
      async function save(values: readonly number[]) {
        const { useBudgetStore } = await import('../../../../src/stores/budget')
        const plans = [{ categoryId: 'Comida', plan: values }]
        useBudgetStore().saveBudgetPlans(plans, YEAR, { onlyIfMissing: true })
      }

      it('el mes que ya escribió el otro se queda como estaba, y se ve, sin avisos', async () => {
        trip.setOffline(true)
        await save(plan)
        await queued(12)
        await otherCell()
        trip.setOffline(false)

        const state = await trip.reload()
        expect(amounts(state)).toEqual(withMarch(350, 200))
        expect(state.budgetCells).toHaveLength(12)
        expect(notice.textContent).toBe('')
      })

      it('deshacerla antes de que salga tampoco toca lo del otro', async () => {
        trip.setOffline(true)
        await save(plan)
        await queued(12)
        await save(plan.map(() => 0))
        await otherCell()
        trip.setOffline(false)

        expect(amounts(await trip.reload())).toEqual(withMarch(0, 200))
      })

      it('deshacerla con parte ya en camino la deshace entera', async () => {
        const release = await sendAndLoseResponse(() => void save(plan))
        await save(plan.map(() => 0))
        release()

        expect(amounts(await trip.reload())).toEqual(withMarch(0, 0))
      })

      it('deshacerla en camino no toca el mes que ya era del otro', async () => {
        await otherCell()
        const release = await sendAndLoseResponse(() => void save(plan))
        await save(plan.map(() => 0))
        // Seven creates not sent yet become 0; the five on their way are followed by an edit.
        await queued(17)
        release()

        expect(amounts(await trip.reload())).toEqual(withMarch(0, 200))
      })

      it('un mes corregido a mano en camino sí se aplica sobre el del otro', async () => {
        const { useBudgetStore } = await import('../../../../src/stores/budget')
        await otherCell()
        const release = await sendAndLoseResponse(() => void save(plan))
        useBudgetStore().updateBudgetValue('Comida', YEAR, MONTH, 400)
        await queued(13)
        release()

        expect(amounts(await trip.reload())).toEqual(withMarch(350, 400))
      })

      it('deshacerla con los meses recién confirmados, aún sin versión en pantalla, los vacía', async () => {
        const { useFinancialStateStore } = await import('../../../../src/stores/financial-state')
        await save(plan)
        await trip.reload()
        useFinancialStateStore().commitState((draft) => {
          draft.budgetCells = draft.budgetCells.map((cell) => ({ ...cell, version: undefined }))
        })
        await save(plan.map(() => 0))

        expect(amounts(await trip.reload())).toEqual(withMarch(0, 0))
      })

      it('un mes corregido después a mano sí se aplica sobre el del otro', async () => {
        const { useBudgetStore } = await import('../../../../src/stores/budget')
        trip.setOffline(true)
        await save(plan)
        await queued(12)
        useBudgetStore().updateBudgetValue('Comida', YEAR, MONTH, 400)
        await otherCell()
        trip.setOffline(false)

        expect(amounts(await trip.reload())).toEqual(withMarch(350, 400))
      })
    })

    it('una edición que aún nombra la celda propia llega a la que ya era del otro', async () => {
      const { useBudgetStore } = await import('../../../../src/stores/budget')
      trip.setOffline(true)
      useBudgetStore().updateBudgetValue('Comida', YEAR, MONTH, 350)
      await queued(1)
      const [create] = (await trip.pending()) as Array<{ command: { data: { id: string } } }>
      await otherCell()
      trip.setOffline(false)
      await trip.syncStore.syncNow()
      await trip.syncStore.enqueueCommand({
        action: 'update',
        entityType: 'budgetEntry',
        entityId: create!.command.data.id,
        baseVersion: 1,
        patch: { amount: 400 },
      })

      expect((await trip.reload()).budgetCells).toMatchObject([{ id: 'otro', amount: 400 }])
    })

    it('la foto del mismo mes, y su edición encolada, quedan en la que guardó el otro', async () => {
      const { useWealthStore } = await import('../../../../src/stores/wealth')
      const save = (value: number) =>
        useWealthStore().saveSnapshot([{ id: 'banco', value }], {
          notify: false,
          year: YEAR,
          month: MONTH,
        })
      await otherSnapshot()
      const release = await sendAndLoseResponse(() => save(2000))
      save(3000)
      await queued(2)
      release()

      const { wealthSnapshots } = await trip.reload()
      expect(wealthSnapshots).toHaveLength(1)
      expect(wealthSnapshotOf(wealthSnapshots, YEAR, MONTH)).toMatchObject({
        id: 'otro',
        balances: { banco: 3000 },
      })
      expect(notice.textContent).toContain('se ha aplicado sobre una versión más reciente')
    })

    it('volver a guardar la foto desde otra pestaña, que no sabe que ya es la del otro, no se pierde', async () => {
      const { useWealthStore } = await import('../../../../src/stores/wealth')
      const { useSyncStore } = await import('../../../../src/stores/sync')
      const save = (value: number) =>
        useWealthStore().saveSnapshot([{ id: 'banco', value }], {
          notify: false,
          year: YEAR,
          month: MONTH,
        })
      const firstTab = getActivePinia()!
      trip.setOffline(true)
      save(2000)
      await queued(1)
      const secondTab = createTestPinia()
      setActivePinia(secondTab)
      const secondSync = useSyncStore()
      await secondSync.init(trip.userId)
      await otherSnapshot()
      trip.setOffline(false)
      setActivePinia(firstTab)
      await trip.syncStore.syncNow()

      // The second tab has not repainted yet: it still shows its own id.
      setActivePinia(secondTab)
      trip.setOffline(true)
      save(3000)
      await queued(1)
      trip.setOffline(false)
      await secondSync.syncNow()
      await secondSync.dispose()
      setActivePinia(firstTab)

      const { wealthSnapshots } = await trip.reload()
      expect(wealthSnapshotOf(wealthSnapshots, YEAR, MONTH)).toMatchObject({
        id: 'otro',
        balances: { banco: 3000 },
      })
    })
  })
})
