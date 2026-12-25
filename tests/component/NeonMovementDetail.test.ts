import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import NeonMovementDetail from '../../src/neon/sections/transactions/NeonMovementDetail.vue'
import { movementDetail } from '../../src/neon/sections/transactions/registry-view-model'
import type { Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { buttonByText } from '../helpers/buttons'

vi.mock('../../src/lib/client/movement-commands', async () => {
  const { Effect } = await import('effect')
  const published = vi.fn(() => Effect.succeed(true))
  return {
    publishMovementCreate: published,
    publishMovementUpdate: published,
    publishMovementRemove: published,
    publishMovementsCreate: published,
    publishMovementsUpdate: published,
    publishMovementsRemove: published,
    buildMovementSavePublication: vi.fn(() => Effect.succeed(null)),
    buildMovementData: vi.fn(() => Effect.succeed(null)),
    movementFingerprint: vi.fn(),
  }
})

const payroll: Transaction = {
  id: 'tx-payroll',
  date: '2026-08-28',
  month: 8,
  type: 'income',
  accountId: 'corriente',
  categoryId: 'Nómina',
  description: 'Nómina de agosto',
  amount: 2000,
  createdAt: '2026-08-28T00:00:00.000Z',
}

let pinia: ReturnType<typeof createPinia>
const wrappers: { unmount(): void }[] = []

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [{ id: 'corriente', kind: 'cash', name: 'Corriente', openingBalance: 0 }]
    draft.categories = [
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
    ]
    draft.transactions = [{ ...payroll }]
  })
})

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

type Wrapper = ReturnType<typeof mount<typeof NeonMovementDetail>>

const dateInput = (wrapper: Wrapper) =>
  wrapper
    .findAll('input')
    .find((input) => input.element.closest('label')?.textContent?.trim().startsWith('Fecha'))

const accountingMonthSelect = (wrapper: Wrapper) =>
  wrapper
    .findAll('select')
    .find((select) => select.element.closest('label')?.textContent?.includes('Cuenta en el mes'))

async function typeDate(wrapper: Wrapper, text: string) {
  const input = dateInput(wrapper)
  if (!input) throw new Error('Falta el campo Fecha')
  await input.setValue(text)
  await input.trigger('change')
}

async function openEditor() {
  const financialStore = useFinancialStateStore()
  const movement = financialStore.transactions[0]
  const wrapper = mount(NeonMovementDetail, {
    attachTo: document.body,
    global: { plugins: [pinia] },
    props: {
      open: true,
      movement,
      detail: movementDetail(movement, financialStore.transactions, {
        currency: 'EUR',
        categories: financialStore.state.categories,
        accountName: () => 'Corriente',
        plannedFor: () => 0,
      }),
    },
  })
  wrappers.push(wrapper)
  const edit = wrapper.findAll('button').find((button) => button.text() === 'Editar')
  if (!edit) throw new Error('Falta el botón Editar')
  await edit.trigger('click')
  return wrapper
}

describe('NeonMovementDetail: edición de fecha y mes contable (#573)', () => {
  it('guarda la fecha nueva y el mes contable elegido sin cambiar la fecha', async () => {
    const wrapper = await openEditor()

    await typeDate(wrapper, '28/08/2026')
    await accountingMonthSelect(wrapper)?.setValue('9')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-08-28',
      month: 9,
    })
  })

  it('al cambiar solo la fecha, el mes contable sigue a la fecha nueva', async () => {
    const wrapper = await openEditor()

    await typeDate(wrapper, '15/09/2026')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-09-15',
      month: 9,
    })
  })

  it('el mes elegido antes de escribir la fecha no se pierde al guardar (#573)', async () => {
    const wrapper = await openEditor()

    await accountingMonthSelect(wrapper)?.setValue('9')
    await typeDate(wrapper, '28/08/2026')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-08-28',
      month: 9,
    })
  })

  it('marca un ingreso como declarado', async () => {
    const wrapper = await openEditor()
    await wrapper.get('[role="switch"][aria-label="Declarado"]').trigger('click')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0].declared).toBe(true)
  })

  it('dice la categoría de una compra plegada y despliega al guardar si falta una cuenta', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.categories.push({ id: 'Cripto', kind: 'investment', name: 'Cripto', sortOrder: 0 })
      draft.transactions = [
        {
          ...payroll,
          type: 'investment',
          categoryId: 'Cripto',
          symbol: 'ETH',
          side: 'buy',
          units: 1,
          unitPrice: 2000,
        },
      ]
    })
    const wrapper = await openEditor()
    const details = wrapper.get('[data-operation-details]')
    expect(details.text()).toContain('Corriente · Cripto')

    await details.trigger('click')
    expect(details.attributes('aria-expanded')).toBe('false')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(details.attributes('aria-expanded')).toBe('true')
  })

  it('guarda «1.250» como mil doscientos cincuenta', async () => {
    const wrapper = await openEditor()

    await wrapper.get('input[name="amount"]').setValue('1.250')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0].amount).toBe(1250)
  })

  it('si no se puede guardar, sigue editando con lo escrito', async () => {
    const queued = vi.spyOn(useSyncStore(), 'queueShown').mockResolvedValue(false)
    const wrapper = await openEditor()

    await wrapper.get('input[name="amount"]').setValue('1.250')
    const form = wrapper.get('form')
    await Promise.all([form.trigger('submit'), form.trigger('submit')])
    await flushPromises()

    expect(queued).toHaveBeenCalledOnce()

    expect(wrapper.get<HTMLInputElement>('input[name="amount"]').element.value).toBe('1.250')
  })

  /** Two movements being saved one after the other, with the answers of the queue on hold. */
  async function saveTwo() {
    const answers: ((saved: boolean) => void)[] = []
    const queued = vi
      .spyOn(useSyncStore(), 'queueShown')
      .mockImplementation(() => new Promise((resolve) => answers.push(resolve as never)))
    const wrapper = await openEditor()
    const submit = () => wrapper.get('form').trigger('submit')
    await submit()
    const bonus = { ...payroll, id: 'tx-bonus', description: 'Paga extra' }
    useFinancialStateStore().commitState((draft) => void draft.transactions.push(bonus))
    await wrapper.setProps({ movement: bonus })
    await buttonByText(wrapper, 'Editar').trigger('click')
    const answerFirst = async (saved: boolean) => {
      answers[0](saved)
      await flushPromises()
    }
    return { wrapper, queued, submit, answerFirst }
  }

  it('guardar un movimiento no cierra la edición del que se abrió después', async () => {
    const { wrapper, answerFirst } = await saveTwo()

    await answerFirst(true)

    expect(wrapper.find('form').exists()).toBe(true)
  })

  it('el guardado que termina no deja guardar dos veces el del otro movimiento', async () => {
    const { queued, submit, answerFirst } = await saveTwo()
    await submit()
    await answerFirst(true)

    await submit()

    expect(queued).toHaveBeenCalledTimes(2)
  })

  it('una sincronización que repite el mismo movimiento no cierra la edición', async () => {
    const wrapper = await openEditor()
    await typeDate(wrapper, '15/09/2026')

    await wrapper.setProps({ movement: { ...payroll } })
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({ date: '2026-09-15' })
  })

  it('una fecha inválida bloquea el guardado con su aviso', async () => {
    const wrapper = await openEditor()

    const input = dateInput(wrapper)
    if (!input) throw new Error('Falta el campo Fecha')
    await input.setValue('99/99/2026')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-08-28',
      month: 8,
    })
    expect(wrapper.get('[role="alert"]').text()).toContain('fecha válida')
  })
})

describe('NeonMovementDetail: procedencia y edición local (#664)', () => {
  const providerMovement: Transaction = {
    id: 'tx-buy',
    date: '2026-03-12',
    month: 3,
    type: 'investment',
    accountId: 'corriente',
    destinationAccountId: 'corriente',
    categoryId: 'Cripto',
    description: 'Compra BTC',
    amount: -101,
    movementCurrency: 'EUR',
    side: 'buy',
    units: 2,
    unitPrice: 50,
    fee: 1,
    symbol: 'BTC',
    instrumentId: 'inst-btc',
    declared: false,
    provenance: {
      provider: 'bitvavo',
      externalId: 'ext-1',
      recurring: true,
      reason: 'Ocurrencia recurrente',
      linkedAt: '2026-03-12T10:00:00.000Z',
    },
    occurrenceId: 'occ-1',
  }

  function seedProviderMovement(): Transaction {
    const store = useFinancialStateStore()
    store.commitState((draft) => {
      draft.categories = [
        ...draft.categories,
        { id: 'Cripto', kind: 'investment', name: 'Cripto', sortOrder: 0 },
        { id: 'Otra', kind: 'investment', name: 'Otra', sortOrder: 1 },
      ]
      draft.transactions = [{ ...providerMovement }]
      draft.recurringRules = [
        {
          id: 'rule-1',
          type: 'investment',
          accountId: 'corriente',
          destinationAccountId: 'corriente',
          categoryId: 'Cripto',
          description: 'Compra BTC recurrente',
          amount: 100,
          frequency: 'monthly',
          interval: 1,
          startDate: '2026-01-01',
          endDate: null,
          active: true,
          lastExecutionDate: '2026-03-10',
          nextOccurrenceDate: '2026-04-10',
          instrumentId: 'inst-btc',
          side: 'buy',
          units: 1,
          unitPrice: 100,
          fee: 1,
        },
      ]
      draft.pendingMovements = [
        {
          id: 'occ-1',
          occurrenceKey: 'rule-1:2026-03-10',
          ruleId: 'rule-1',
          occurrenceDate: '2026-03-10',
          type: 'investment',
          accountId: 'corriente',
          destinationAccountId: 'corriente',
          categoryId: 'Cripto',
          description: 'Compra BTC recurrente',
          amount: 100,
          instrumentId: 'inst-btc',
          side: 'buy',
          units: 1,
          unitPrice: 100,
          fee: 1,
          status: 'confirmed',
          transactionId: 'tx-buy',
          createdAt: '2026-03-10T00:00:00.000Z',
          updatedAt: '2026-03-12T00:00:00.000Z',
        },
      ]
    })
    return store.transactions[0]
  }

  function mountRead(movement: Transaction) {
    const financialStore = useFinancialStateStore()
    const wrapper = mount(NeonMovementDetail, {
      attachTo: document.body,
      global: { plugins: [pinia] },
      props: {
        open: true,
        movement,
        detail: movementDetail(movement, financialStore.transactions, {
          currency: 'EUR',
          categories: financialStore.state.categories,
          accountName: () => 'Corriente',
          plannedFor: () => 0,
        }),
      },
    })
    wrappers.push(wrapper)
    return wrapper
  }

  it('shows double provenance and, unfolded because they differ, planned vs executed values and the link', () => {
    const movement = seedProviderMovement()
    const wrapper = mountRead(movement)

    expect(wrapper.get('[data-provenance-badge="recurring"]').text()).toBe('Recurrente · Cumplida')
    expect(wrapper.get('[data-provenance-badge="provider"]').text()).toBe('Bitvavo')
    const amountRow = wrapper.get('[data-comparison-row="Importe"]').text()
    expect(amountRow).toContain('100,00')
    expect(amountRow).toContain('101,00')
    const details = wrapper.get('details')
    expect(details.element.open).toBe(true)
    expect(details.text()).toContain('Datos de Bitvavo')
    expect(details.text()).toContain('Compra BTC recurrente')
    expect(details.text()).toContain('ext-1')
  })

  it('folds the plan while it matches what was executed', () => {
    seedProviderMovement()
    const store = useFinancialStateStore()
    store.commitState((draft) => {
      Object.assign(draft.pendingMovements[0], {
        occurrenceDate: '2026-03-12',
        amount: 101,
        units: 2,
        unitPrice: 50,
      })
    })
    const wrapper = mountRead(store.transactions[0])

    expect(wrapper.get('details').element.open).toBe(false)
  })

  it('keeps financial fields locked while description, category, declared and month remain editable', async () => {
    const movement = seedProviderMovement()
    const wrapper = mountRead(movement)
    const edit = wrapper.findAll('button').find((button) => button.text() === 'Editar')
    expect(edit).toBeDefined()
    await edit!.trigger('click')

    expect(wrapper.find('input[name="amount"]').exists()).toBe(false)
    expect(dateInput(wrapper)).toBeUndefined()
    expect(wrapper.get('[data-movement-locked-fields]').text()).toContain('Bitvavo')

    await wrapper.get('input[name="description"]').setValue('Compra BTC editada')
    // happy-dom has no popover API: choosing an option closes its panel with it.
    Object.assign(HTMLElement.prototype, { hidePopover() {} })
    const category = wrapper.findAll('button').find((button) => button.text() === 'Otra')
    expect(category).toBeDefined()
    await category!.trigger('click')
    delete (HTMLElement.prototype as { hidePopover?: () => void }).hidePopover
    const declared = wrapper
      .findAll('button')
      .find((button) => button.attributes('role') === 'switch')
    expect(declared).toBeDefined()
    await declared!.trigger('click')
    await accountingMonthSelect(wrapper)?.setValue('9')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      description: 'Compra BTC editada',
      categoryId: 'Otra',
      declared: true,
      month: 9,
      amount: -101,
      date: '2026-03-12',
    })
  })
})

describe('NeonMovementDetail: edición de una operación de inversión (#684)', () => {
  const buy: Transaction = {
    id: 'tx-btc',
    date: '2026-03-12',
    month: 3,
    type: 'investment',
    accountId: 'corriente',
    destinationAccountId: 'crypto',
    categoryId: 'Cripto',
    description: 'Compra 0.001 BTC',
    amount: 50,
    movementCurrency: 'EUR',
    side: 'buy',
    units: 0.001,
    unitPrice: 50000,
    fee: 0,
    symbol: 'BTC',
    instrumentId: 'inst-btc',
    declared: false,
  }

  const stored = () => useFinancialStateStore().transactions.find(({ id }) => id === buy.id)

  async function openTrade(others: Transaction[]) {
    const store = useFinancialStateStore()
    store.commitState((draft) => {
      draft.accounts = [
        ...draft.accounts,
        { id: 'crypto', kind: 'investment', name: 'Crypto', openingBalance: 0 },
      ]
      draft.categories = [
        ...draft.categories,
        { id: 'Cripto', kind: 'investment', name: 'Cripto', sortOrder: 0 },
      ]
      draft.instruments = [
        {
          id: 'inst-btc',
          type: 'crypto',
          symbol: 'BTC',
          market: 'cripto',
          currency: 'EUR',
          active: true,
        },
      ]
      draft.transactions = [{ ...buy }, ...others]
    })
    const movement = stored()
    if (!movement) throw new Error('Falta la compra')
    const wrapper = mount(NeonMovementDetail, {
      attachTo: document.body,
      global: { plugins: [pinia] },
      props: {
        open: true,
        movement,
        detail: movementDetail(movement, store.transactions, {
          currency: 'EUR',
          categories: store.state.categories,
          accountName: () => 'Corriente',
          plannedFor: () => 0,
        }),
      },
    })
    wrappers.push(wrapper)
    return wrapper
  }

  it('recalcula el importe y actualiza la operación al guardar', async () => {
    const wrapper = await openTrade([
      { ...buy, id: 'before', date: '2026-01-10', month: 1, units: 2 },
    ])

    await buttonByText(wrapper, 'Editar').trigger('click')
    await wrapper.get('input[name="units"]').setValue('1.002')
    await wrapper.get('input[name="unitPrice"]').setValue('60000')
    // The fee is money («1.002» is a thousand and two); units and price are not.
    await wrapper.get('input[name="fee"]').setValue('1.002')
    const sell = wrapper.findAll('button').find((button) => button.text() === 'Venta')
    if (!sell) throw new Error('Falta el selector de operación')
    await sell.trigger('click')
    await wrapper.get('form').trigger('submit')

    expect(stored()).toMatchObject({
      id: 'tx-btc',
      side: 'sell',
      units: 1.002,
      unitPrice: 60000,
      fee: 1002,
      amount: -59118,
      description: 'Venta 1.002 BTC',
    })
  })

  const laterSale: Transaction = { ...buy, id: 'sale', date: '2026-04-20', month: 4, side: 'sell' }
  const uncovered = 'Faltarían 0,001 títulos de BTC el 20 de abril'

  it('no elimina a la primera una compra que deja una venta posterior sin títulos', async () => {
    const wrapper = await openTrade([laterSale])
    await buttonByText(wrapper, 'Eliminar').trigger('click')

    expect(wrapper.get('[role="alertdialog"]').text()).toContain(uncovered)
    expect(wrapper.emitted('delete')).toBeUndefined()

    await buttonByText(wrapper, 'Eliminar igualmente').trigger('click')
    expect(wrapper.emitted('delete')).toHaveLength(1)
  })

  it('no guarda a la primera una edición que deja una venta posterior sin títulos', async () => {
    const wrapper = await openTrade([laterSale])
    await buttonByText(wrapper, 'Editar').trigger('click')
    await typeDate(wrapper, '01/05/2026')
    await wrapper.get('form').trigger('submit')

    expect(wrapper.get('[role="alertdialog"]').text()).toContain(uncovered)
    expect(stored()?.date).toBe('2026-03-12')

    await buttonByText(wrapper, 'Guardar igualmente').trigger('click')
    expect(stored()?.date).toBe('2026-05-01')
  })
})
