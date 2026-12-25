// @vitest-environment happy-dom
/**
 * Un formulario de edición está abierto cuando llega lo que otro dispositivo cambió en la misma
 * fila: guardar manda solo lo que la persona tocó, y lo del otro se queda.
 */

import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, type Component } from 'vue'

import { useEntrySheet } from '../../../../src/composables/useEntrySheet'
import { runWithDb } from '../../../../src/db/database'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as budget from '../../../../src/db/repositories/budget-entries'
import * as goals from '../../../../src/db/repositories/goals'
import * as market from '../../../../src/db/repositories/market'
import * as pendings from '../../../../src/db/repositories/pending-movements'
import * as rules from '../../../../src/db/repositories/recurring-rules'
import * as subscriptions from '../../../../src/db/repositories/subscriptions'
import * as transactions from '../../../../src/db/repositories/transactions'
import { plannedAmount } from '../../../../src/lib/budget-cells'
import type { SyncEntityType } from '../../../../src/lib/server/sync/command-schemas'
import { useEntryForm } from '../../../../src/neon/entry/use-entry-form'
import { useNeonBudgetScreens } from '../../../../src/neon/sections/budget/budget-screens'
import NeonBudgetSection from '../../../../src/neon/sections/budget/NeonBudgetSection.vue'
import NeonGoalsSection from '../../../../src/neon/sections/goals/NeonGoalsSection.vue'
import NeonCategoryList from '../../../../src/neon/sections/settings/NeonCategoryList.vue'
import NeonEntitySheet from '../../../../src/neon/sections/settings/NeonEntitySheet.vue'
import NeonMovementDetail from '../../../../src/neon/sections/transactions/NeonMovementDetail.vue'
import NeonSubscriptions from '../../../../src/neon/sections/transactions/NeonSubscriptions.vue'
import { movementDetail } from '../../../../src/neon/sections/transactions/registry-view-model'
import type { State } from '../../../../src/scripts/types'
import { useFinancialStateStore } from '../../../../src/stores/financial-state'
import { useMovementsStore } from '../../../../src/stores/movements'
import { useSettingsStore } from '../../../../src/stores/settings'
import { startRoundTrip, type RoundTrip } from './harness'

const currency = 'EUR'

describe('round trip: llega un cambio de otro dispositivo con el formulario abierto', () => {
  let trip: RoundTrip
  let instrumentId: string
  let wrapper: VueWrapper | undefined

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2026-07-15T10:00:00'), toFake: ['Date'] })
    trip = await startRoundTrip(async (db, userId) => {
      for (const [id, kind] of [
        ['banco', 'cash'],
        ['broker', 'investment'],
      ] as const) {
        const account = { id, name: id, kind, currency, openingBalance: 100 }
        await runWithDb(db, accounts.create(userId, account))
      }
      for (const [id, name, kind] of [
        ['casa', 'Casa', 'expense'],
        ['viaje', 'Viaje', 'saving'],
        ['fondos', 'Fondos', 'investment'],
      ] as const) {
        await runWithDb(db, accounts.createCategory(userId, { id, name, kind }))
      }
      const instrument = await runWithDb(
        db,
        market.createInstrument({
          symbol: 'VWCE',
          market: '',
          type: 'etf',
          provider: 'yahoo',
          currency,
        }),
      )
      instrumentId = instrument.id
      await runWithDb(db, market.createUserInstrument(userId, { instrumentId }))
      const expense = {
        accountId: 'banco',
        categoryId: 'casa',
        type: 'expense',
        amount: 50,
        currency,
      }
      await runWithDb(
        db,
        transactions.create(userId, {
          ...expense,
          id: 'gasto',
          date: '2026-06-01',
          description: 'Súper',
        }),
      )
      await runWithDb(
        db,
        transactions.create(userId, {
          id: 'compra',
          accountId: 'banco',
          destinationAccountId: 'broker',
          categoryId: 'fondos',
          type: 'investment',
          date: '2026-06-02',
          description: 'Mi fondo',
          amount: 201,
          currency,
          operation: { instrumentId, side: 'buy', units: 2, unitPrice: 100, fee: 1 },
        }),
      )
      // Saved before operations kept their exchange.
      await runWithDb(
        db,
        transactions.create(userId, {
          id: 'dolares',
          accountId: 'banco',
          destinationAccountId: 'broker',
          categoryId: 'fondos',
          type: 'investment',
          date: '2026-06-02',
          description: 'Mi fondo en dólares',
          amount: 201,
          currency: 'USD',
          operation: { instrumentId, side: 'buy', units: 2, unitPrice: 100, fee: 1 },
        }),
      )
      const schedule = { frequency: 'monthly' as const, startDate: '2026-08-01' }
      await runWithDb(
        db,
        subscriptions.create(userId, {
          ...schedule,
          id: 'cuota',
          name: 'Música',
          accountId: 'banco',
          categoryId: 'casa',
          amount: 10,
          currency,
          nextChargeDate: '2026-08-01',
        }),
      )
      await runWithDb(
        db,
        rules.create(userId, {
          ...expense,
          ...schedule,
          id: 'alquiler',
          name: 'Alquiler',
          nextRunDate: '2026-08-01',
        }),
      )
      await runWithDb(
        db,
        pendings.create(userId, {
          ...expense,
          id: 'pendiente',
          recurringRuleId: 'alquiler',
          dueDate: '2026-07-01',
          description: 'Alquiler',
          status: 'pending',
        }),
      )
      for (const id of ['japon', 'coche']) {
        await runWithDb(
          db,
          goals.create(userId, {
            id,
            key: `saving:${id}`,
            name: id,
            categoryId: 'viaje',
            targetAmount: 3000,
            currency,
            targetYear: 2027,
            targetMonth: 6,
            monthlyAmount: 100,
          }),
        )
      }
      for (const month of [7, 8]) {
        await runWithDb(
          db,
          budget.create(userId, {
            id: `casa-${month}`,
            categoryId: 'casa',
            year: 2026,
            month,
            amount: 100,
            currency,
          }),
        )
      }
    })
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
    useEntrySheet().closeEntrySheet()
    trip.cleanup()
    vi.useRealTimers()
  })

  /** Another device's change lands on this one, with the form still open. */
  async function arrives(
    entityType: SyncEntityType,
    entityId: string,
    patch: Record<string, unknown>,
    baseVersion = 1,
  ): Promise<void> {
    await trip.asOtherDevice([
      {
        commandId: `otro-${baseVersion}`,
        action: 'update',
        entityType,
        entityId,
        baseVersion,
        patch,
      },
    ])
    await trip.syncStore.syncNow()
    await flushPromises()
  }

  function show(component: Component, props: Record<string, unknown> = {}): VueWrapper {
    wrapper = mount(component, {
      props,
      global: { plugins: [getActivePinia()!] },
      attachTo: document.body,
    })
    return wrapper
  }

  /** The button whose text starts like this. */
  async function press(name: string): Promise<void> {
    const button = wrapper!.findAll('button').find((item) => item.text().startsWith(name))
    if (!button) throw new Error(`Sin botón «${name}»`)
    await button.trigger('click')
  }

  async function submit(selector: string): Promise<State> {
    await wrapper!.get(selector).trigger('submit')
    await flushPromises()
    return trip.reload()
  }

  describe('el detalle de un movimiento', () => {
    async function edit(id: string): Promise<void> {
      const Panel = defineComponent(() => () => {
        const { transactions, state } = useFinancialStateStore()
        const movement = transactions.find((item) => item.id === id)!
        return h(NeonMovementDetail, {
          open: true,
          movement,
          detail: movementDetail(movement, transactions, {
            currency,
            categories: state.categories,
            accountName: (account) => account,
            plannedFor: () => 0,
          }),
        })
      })
      show(Panel)
      await press('Editar')
    }
    const save = async (id: string) =>
      (await submit('#neon-movement-edit')).transactions.find((item) => item.id === id)

    it('conserva el importe del otro al cambiar aquí la descripción', async () => {
      await edit('gasto')
      await arrives('transaction', 'gasto', { amount: 75 })
      await wrapper!.get('[name="description"]').setValue('Súper del barrio')

      expect(await save('gasto')).toMatchObject({ description: 'Súper del barrio', amount: 75 })
    })

    it('conserva el mes en que lo cuenta el otro al cambiar aquí el día', async () => {
      await edit('gasto')
      await arrives('transaction', 'gasto', { accountingMonth: 5 })
      const day = wrapper!
        .findAll('input')
        .find((input) => input.element.closest('label')?.textContent?.trim().startsWith('Fecha'))!
      await day.setValue('03/07/2026')
      await day.trigger('change')

      expect(await save('gasto')).toMatchObject({ date: '2026-07-03', month: 5 })
    })

    it('conserva la operación del otro al cambiar aquí la descripción', async () => {
      await edit('compra')
      await arrives('transaction', 'compra', {
        amount: 301,
        currency,
        operation: { instrumentId, side: 'buy', units: 3, unitPrice: 100, fee: 1, exchange: null },
      })
      await wrapper!.get('[name="description"]').setValue('El fondo')

      expect(await save('compra')).toMatchObject({ description: 'El fondo', units: 3, amount: 301 })
    })

    it('guarda entera la operación de aquí si los dos la cambian', async () => {
      await edit('compra')
      await arrives('transaction', 'compra', {
        amount: 301,
        currency,
        operation: { instrumentId, side: 'buy', units: 3, unitPrice: 100, fee: 1, exchange: null },
      })
      await wrapper!.get('[name="unitPrice"]').setValue('110')

      expect(await save('compra')).toMatchObject({ units: 2, unitPrice: 110, amount: 221 })
    })

    it('el cambio que propone la app no pisa la operación del otro', async () => {
      const server = globalThis.fetch
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
        url.startsWith('/api/market/operation-rate')
          ? Promise.resolve(
              Response.json({ rate: { rate: 0.9, date: '2026-06-02', stale: false } }),
            )
          : server(url, init),
      )
      await edit('dolares')
      const rate = wrapper!.get<HTMLInputElement>('[name="exchangeRate"]').element
      await vi.waitFor(() => expect(rate.value).toBe('0,9'))
      const operation = { instrumentId, side: 'buy', units: 3, unitPrice: 100, fee: 1 }
      const exchange = { currency: 'USD', rate: 0.8, shownIn: 'base' }
      await arrives('transaction', 'dolares', {
        amount: 240.8,
        currency,
        operation: { ...operation, exchange },
      })
      await wrapper!.get('[name="description"]').setValue('El fondo')

      expect(await save('dolares')).toMatchObject({ description: 'El fondo', units: 3, exchange })
    })
  })

  it('un pendiente se confirma con el importe del otro y la descripción de aquí', async () => {
    const { pendingMovements } = useFinancialStateStore().state
    useEntrySheet().openPendingEdit(pendingMovements.find((item) => item.id === 'pendiente')!)
    let entry!: ReturnType<typeof useEntryForm>
    show(
      defineComponent(() => {
        entry = useEntryForm({
          refuse: (field, message) => expect.fail(`${field}: ${message}`),
          validateDate: () => true,
          saveInvestment: () => Promise.resolve(false),
          afterReset: () => {},
          investmentOnly: () => false,
        })
        return () => null
      }),
    )
    entry.fillFromPending(useEntrySheet().pending.value!)
    await nextTick()
    await arrives('pendingMovement', 'pendiente', { amount: 75 })
    entry.form.description = 'Alquiler de julio'
    await entry.save()

    expect((await trip.reload()).transactions).toContainEqual(
      expect.objectContaining({ description: 'Alquiler de julio', amount: 75 }),
    )
  })

  describe('una suscripción', () => {
    async function edit(): Promise<void> {
      show(NeonSubscriptions)
      await press('Música')
      await press('Editar')
    }
    const save = async () => (await submit('#neon-subscription-form')).subscriptions[0]

    it('conserva el importe y el próximo cobro del otro al cambiar aquí el nombre', async () => {
      await edit()
      await arrives('subscription', 'cuota', { amount: 12, nextChargeDate: '2026-09-01' })
      await wrapper!.get('[name="name"]').setValue('Música en casa')

      expect(await save()).toMatchObject({
        name: 'Música en casa',
        amount: 12,
        nextChargeDate: '2026-09-01',
      })
    })

    it('lleva juntos la frecuencia de aquí y el próximo cobro que se veía', async () => {
      await edit()
      await arrives('subscription', 'cuota', { nextChargeDate: '2026-09-01' })
      await wrapper!.get('[name="frequency"]').setValue('yearly')

      expect(await save()).toMatchObject({ frequency: 'yearly', nextChargeDate: '2026-08-01' })
    })

    describe('si su cobro se hace solo con el formulario abierto', () => {
      const charges = () =>
        useFinancialStateStore()
          .transactions.filter(({ subscriptionId }) => subscriptionId === 'cuota')
          .map(({ date }) => date)

      async function chargedOn(day: string): Promise<void> {
        vi.setSystemTime(new Date(`${day}T10:00:00`))
        await trip.syncStore.syncNow()
        await flushPromises()
      }

      it('la frecuencia nueva cuenta desde ese cobro, que no se repite aunque se haya borrado', async () => {
        await edit()
        await chargedOn('2026-08-01')
        expect(charges()).toEqual(['2026-08-01'])
        const [charge] = useFinancialStateStore().transactions.filter(
          ({ subscriptionId }) => subscriptionId === 'cuota',
        )
        await useMovementsStore().deleteTransaction(charge.id)
        await wrapper!.get('[name="frequency"]').setValue('yearly')

        expect(await save()).toMatchObject({ frequency: 'yearly', nextChargeDate: '2027-08-01' })
        expect(charges()).toEqual([])
      })

      it('la frecuencia nueva conserva el día 31 en que se cobra', async () => {
        const schedule = { startDate: '2026-07-31', nextChargeDate: '2026-09-30' }
        await arrives('subscription', 'cuota', schedule)
        await edit()
        await chargedOn('2026-10-01')
        await wrapper!.get('[name="frequency"]').setValue('quarterly')

        expect(await save()).toMatchObject({
          frequency: 'quarterly',
          startDate: '2026-07-31',
          nextChargeDate: '2026-12-31',
        })
        expect(charges()).toEqual(['2026-09-30'])
      })

      it.each([
        ['la frecuencia', { frequency: 'yearly', nextChargeDate: '2027-08-01' }],
        ['el día', { startDate: '2026-08-20', nextChargeDate: '2026-08-20' }],
      ])('si el otro cambia después %s, vale el calendario de aquí', async (_, schedule) => {
        await edit()
        await chargedOn('2026-08-02')
        await arrives('subscription', 'cuota', schedule, 2)
        await wrapper!.get('[name="frequency"]').setValue('quarterly')

        expect(await save()).toMatchObject({
          frequency: 'quarterly',
          startDate: '2026-08-01',
          nextChargeDate: '2026-11-01',
        })
      })

      it('cambiar solo el nombre con otro cobro ya vencido conserva el día 31', async () => {
        const schedule = { startDate: '2026-07-31', nextChargeDate: '2026-08-31' }
        await arrives('subscription', 'cuota', schedule)
        await edit()
        await chargedOn('2026-09-01')
        vi.setSystemTime(new Date('2026-10-01T10:00:00'))
        await wrapper!.get('[name="name"]').setValue('Radio')

        expect(await save()).toMatchObject({
          name: 'Radio',
          startDate: '2026-07-31',
          nextChargeDate: '2026-10-31',
        })
        expect(charges()).toEqual(['2026-08-31', '2026-09-30'])
      })

      it('la fecha que se escribe aquí manda', async () => {
        await edit()
        await chargedOn('2026-08-01')
        await wrapper!.get('[name="nextChargeDate"]').setValue('2026-08-20')

        expect(await save()).toMatchObject({
          startDate: '2026-08-20',
          nextChargeDate: '2026-08-20',
        })
        expect(charges()).toEqual(['2026-08-01'])
      })
    })
  })

  describe('los objetivos', () => {
    /** Opens the form of the selected goal and returns which one it is. */
    async function edit(): Promise<string> {
      show(NeonGoalsSection, { isActive: true })
      await wrapper!.get('[data-goal-edit]').trigger('click')
      return useFinancialStateStore().state.goals.find(
        ({ name }) => name === wrapper!.get<HTMLInputElement>('[name="goalName"]').element.value,
      )!.id
    }

    it('uno conserva el importe del otro al cambiar aquí el nombre', async () => {
      const id = await edit()
      await arrives('goal', id, { targetAmount: 4000 })
      await wrapper!.get('[name="goalName"]').setValue('Kioto')

      expect((await submit('#neon-goal-form')).goals).toContainEqual(
        expect.objectContaining({ id, name: 'Kioto', targetAmount: 4000 }),
      )
    })

    it('reintentar un guardado que falló conserva el último importe del otro', async () => {
      const id = await edit()
      await arrives('goal', id, { targetAmount: 4000 })
      await wrapper!.get('[name="goalName"]').setValue('Kioto')
      vi.spyOn(trip.syncStore, 'publishShown').mockResolvedValueOnce(false)
      await wrapper!.get('#neon-goal-form').trigger('submit')
      await flushPromises()
      await arrives('goal', id, { targetAmount: 5000 }, 2)

      expect((await submit('#neon-goal-form')).goals).toContainEqual(
        expect.objectContaining({ id, name: 'Kioto', targetAmount: 5000 }),
      )
    })

    it('repartir el ahorro conserva la aportación que cambió el otro', async () => {
      show(NeonGoalsSection, { isActive: true })
      await press('Repartir el ahorro')
      await arrives('goal', 'coche', { monthlyAmount: 250 })
      await wrapper!.get('[aria-label="Al mes para japon"]').setValue('150')

      const { goals: saved } = await submit('#neon-goal-split-form')
      expect(Object.fromEntries(saved.map((goal) => [goal.id, goal.monthlyAmount]))).toEqual({
        japon: 150,
        coche: 250,
      })
    })
  })

  it('una cuenta conserva el saldo inicial del otro al cambiar aquí el nombre', async () => {
    const row = { id: 'banco', name: 'banco', openingBalance: 100 }
    show(NeonEntitySheet, { kind: 'cash', open: true, row })
    await arrives('account', 'banco', { openingBalance: 3000 })
    await wrapper!.get('[name="name"]').setValue('Banco Azul')

    expect((await submit('#neon-entity-form-cash')).accounts).toContainEqual(
      expect.objectContaining({ id: 'banco', name: 'Banco Azul', openingBalance: 3000 }),
    )
  })

  describe('una categoría', () => {
    async function edit(): Promise<void> {
      show(
        defineComponent(() => () => {
          const tags = useSettingsStore().viewModel.expenseCategories
          return h(NeonCategoryList, { title: 'Gastos', noun: 'de gastos', kind: 'expense', tags })
        }),
      )
      await wrapper!.get('[aria-expanded]').trigger('click')
    }
    async function save() {
      await press('Guardar')
      await flushPromises()
      return (await trip.reload()).categories.find((item) => item.id === 'casa')
    }

    it('conserva el nombre del otro al cambiar aquí el emoji', async () => {
      await edit()
      await arrives('category', 'casa', { name: 'Hogar' })
      await wrapper!.get('[aria-label^="Emoji de"]').setValue('🏡')

      expect(await save()).toMatchObject({ name: 'Hogar', emoji: '🏡' })
    })

    it('conserva el emoji del otro al cambiar aquí el nombre', async () => {
      await edit()
      await arrives('category', 'casa', { emoji: '🏡' })
      await wrapper!.get('[aria-label^="Nombre de"]').setValue('Hogar')

      expect(await save()).toMatchObject({ name: 'Hogar', emoji: '🏡' })
    })
  })

  describe('el presupuesto', () => {
    async function openYear(): Promise<void> {
      useNeonBudgetScreens().go('year')
      show(NeonBudgetSection, { isActive: true })
      await flushPromises()
    }
    const planned = async (month: 7 | 8) =>
      plannedAmount((await trip.reload()).budgetCells, 'casa', 2026, month)

    it('salir de una celda sin tocarla conserva lo que puso el otro', async () => {
      await openYear()
      await wrapper!.get('button[aria-label*="Casa"][aria-label*="julio"]').trigger('click')
      await arrives('budgetEntry', 'casa-7', { amount: 150 })
      await wrapper!.get('input[aria-label*="Casa"][aria-label*="julio"]').trigger('blur')
      await flushPromises()

      expect(await planned(7)).toBe(150)
    })

    it('el plan del año conserva lo escrito aquí y los meses que cambia el otro', async () => {
      await openYear()
      await press('Casa')
      await wrapper!.get('#budget-plan-form [aria-label*="julio"]').setValue('120')
      await arrives('budgetEntry', 'casa-8', { amount: 150 })
      await arrives('budgetEntry', 'casa-8', { amount: 180 }, 2)
      await submit('#budget-plan-form')

      expect(await planned(8)).toBe(180)
      expect(await planned(7)).toBe(120)
    })
  })
})
