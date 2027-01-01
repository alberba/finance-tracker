import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { h, ref } from 'vue'

import NeonRuleFormPanel from '../../src/neon/sections/settings/NeonRuleFormPanel.vue'
import type { Instrument } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'

let pinia: ReturnType<typeof createPinia>
let unmount = (): void => undefined

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [
      { id: 'nomina', kind: 'cash', name: 'Nómina', openingBalance: 0 },
      { id: 'hucha', kind: 'cash', name: 'Hucha', openingBalance: 0 },
    ]
    draft.categories = [{ id: 'casa', kind: 'expense', name: 'Casa', sortOrder: 0 }]
  })
})

afterEach(() => unmount())

function openPanel(props: { ruleId?: string } = {}) {
  const open = ref(true)
  const wrapper = mount(
    () =>
      h(NeonRuleFormPanel, {
        ...props,
        open: open.value,
        'onUpdate:open': (value: boolean) => (open.value = value),
      }),
    { attachTo: document.body, global: { plugins: [pinia] } },
  )
  unmount = () => wrapper.unmount()
  const button = (label: string) =>
    wrapper.findAll<HTMLButtonElement>('button').find((item) => item.text() === label)!
  const field = (name: string) => wrapper.get<HTMLInputElement>(`[name="${name}"]`)
  return { open, wrapper, button, field, submit: () => wrapper.get('form').trigger('submit') }
}

const rules = () => useFinancialStateStore().state.recurringRules

/** With an owner but no local database open, nothing can be made durable. */
const breakLocalStorage = () => (useSyncStore().userId = 'sin-base-local')
const restoreLocalStorage = () => (useSyncStore().userId = null)

it('si el guardado local falla, el panel sigue abierto con lo escrito y deja reintentar', async () => {
  const { open, field, submit } = openPanel()
  await field('description').setValue('Alquiler')
  await field('amount').setValue('800')
  breakLocalStorage()
  await submit()
  await flushPromises()

  expect(open.value).toBe(true)
  expect(field('description').element.value).toBe('Alquiler')
  expect(field('amount').element.value).toBe('800')

  restoreLocalStorage()
  await submit()
  await flushPromises()
  expect(rules()).toMatchObject([{ description: 'Alquiler', amount: 800 }])
  expect(open.value).toBe(false)
})

it('enviar dos veces seguidas crea una sola regla', async () => {
  const { field, submit } = openPanel()
  await field('description').setValue('Alquiler')
  await field('amount').setValue('800')
  await Promise.all([submit(), submit()])
  await flushPromises()

  expect(rules()).toHaveLength(1)
})

it('una regla de ahorro sin categorías crea la suya, con el nombre de la regla', async () => {
  const { open, button, field, submit } = openPanel()
  await button('Ahorro').trigger('click')
  await field('description').setValue('Viaje a Japón')
  await field('amount').setValue('150')
  expect(button('Crear regla').element.disabled).toBe(false)
  await submit()
  await flushPromises()

  const category = useFinancialStateStore().state.categories.find((item) => item.kind === 'saving')
  expect(category?.name).toBe('Viaje a Japón')
  expect(rules()).toMatchObject([{ type: 'saving', categoryId: category!.id }])
  expect(open.value).toBe(false)
})

it('lo escrito que vuelve no se pierde con un Escape sin preguntar', async () => {
  const left = openPanel()
  await left.field('description').setValue('Alquiler')
  unmount()

  const { open, wrapper } = openPanel()
  await wrapper.get('dialog').trigger('cancel')
  await flushPromises()

  expect(wrapper.get('[role="alertdialog"]').text()).toContain('¿Descartar lo escrito?')
  expect(open.value).toBe(true)
})

it('lo escrito vuelve sin la cuenta que se borró mientras tanto, y pide otra', async () => {
  const left = openPanel()
  await left.field('description').setValue('Alquiler')
  await left.field('amount').setValue('800')
  await left.field('accountId').setValue('hucha')
  unmount()
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = draft.accounts.filter(({ id }) => id !== 'hucha')
  })

  const { button, field } = openPanel()
  expect(field('description').element.value).toBe('Alquiler')
  expect(button('Crear regla').element.disabled).toBe(true)
  await field('accountId').setValue('nomina')
  expect(button('Crear regla').element.disabled).toBe(false)
})

it('un plan de compra guarda el importe y el instrumento, sin títulos ni precio', async () => {
  useFinancialStateStore().commitState((draft) => {
    draft.accounts.push({ id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 })
    draft.instruments = [
      { id: 'aged', symbol: 'AGED', market: 'XETRA', type: 'etf', currency: 'EUR' },
      { id: 'btc', symbol: 'BTC', market: 'cripto', type: 'crypto', currency: 'EUR' },
    ].map((instrument) => ({ ...instrument, provider: 'yahoo', active: true }) as Instrument)
  })
  const { open, button, field, submit } = openPanel()
  await button('Inversión').trigger('click')
  await field('description').setValue('Plan mensual')
  await field('instrumentId').setValue('aged')
  await field('amount').setValue('55')
  await submit()
  await flushPromises()

  expect(open.value).toBe(false)
  const [rule] = rules()
  expect(rule).toMatchObject({
    type: 'investment',
    side: 'buy',
    instrumentId: 'aged',
    amount: 55,
    accountId: 'nomina',
    destinationAccountId: 'broker',
  })
  expect(rule.units).toBeUndefined()
  expect(rule.unitPrice).toBeUndefined()
})

it('al elegir qué se compra propone las cuentas y la categoría de su última compra', async () => {
  const buy = (id: string, date: string, destinationAccountId: string, categoryId: string) => ({
    id,
    date,
    month: 5 as const,
    type: 'investment' as const,
    accountId: 'hucha',
    destinationAccountId,
    categoryId,
    description: 'Compra',
    amount: 55,
    instrumentId: 'aged',
    side: 'buy' as const,
    units: 5,
    unitPrice: 11,
  })
  useFinancialStateStore().commitState((draft) => {
    draft.accounts.push(
      { id: 'oro', kind: 'investment', name: 'Oro', openingBalance: 0 },
      { id: 'etf', kind: 'investment', name: 'ETF AGED', openingBalance: 0 },
    )
    draft.categories.push(
      { id: 'c-oro', kind: 'investment', name: 'Oro', sortOrder: 0 },
      { id: 'c-etf', kind: 'investment', name: 'ETF AGED', sortOrder: 1 },
    )
    draft.instruments = ['aaa', 'aged'].map((id) => ({
      id,
      symbol: id.toUpperCase(),
      type: 'etf',
      currency: 'EUR',
      provider: 'yahoo',
      active: true,
    })) as Instrument[]
    draft.transactions = [
      buy('vieja', '2026-04-16', 'oro', 'c-oro'),
      buy('nueva', '2026-05-16', 'etf', 'c-etf'),
    ]
  })
  const { button, field, submit } = openPanel()
  await button('Inversión').trigger('click')
  await field('instrumentId').setValue('aged')
  await field('description').setValue('Plan mensual')
  await field('amount').setValue('55')
  await submit()
  await flushPromises()

  expect(rules()).toMatchObject([
    { accountId: 'hucha', destinationAccountId: 'etf', categoryId: 'c-etf' },
  ])
})

it('una compra guardada sin cuenta de inversión la pide, y se edita sin sus títulos de antes', async () => {
  useFinancialStateStore().commitState((draft) => {
    draft.accounts.push({ id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 })
    draft.categories.push({ id: 'cripto', kind: 'investment', name: 'Cripto', sortOrder: 0 })
    draft.recurringRules = [
      {
        id: 'btc',
        type: 'investment',
        side: 'buy',
        accountId: 'nomina',
        categoryId: 'cripto',
        description: 'Compra BTC',
        amount: 50,
        units: 0.001,
        unitPrice: 50000,
        instrumentId: 'btc',
        frequency: 'weekly',
        interval: 1,
        startDate: '2026-12-18',
        endDate: null,
        active: true,
        lastExecutionDate: '2099-01-01',
        nextOccurrenceDate: '2099-01-08',
      },
    ]
  })
  const { open, button, field, submit } = openPanel({ ruleId: 'btc' })
  expect(button('Guardar').element.disabled).toBe(true)
  await field('destinationAccountId').setValue('broker')
  await field('amount').setValue('60')
  await submit()
  await flushPromises()

  expect(open.value).toBe(false)
  const [rule] = rules()
  expect(rule).toMatchObject({
    amount: 60,
    destinationAccountId: 'broker',
    startDate: '2026-12-18',
  })
  expect(rule.units).toBeUndefined()
})

function saveRent(): void {
  useFinancialStateStore().commitState((draft) => {
    draft.recurringRules = [
      {
        id: 'alquiler',
        type: 'expense',
        accountId: 'nomina',
        categoryId: 'casa',
        description: 'Alquiler',
        amount: 800,
        frequency: 'monthly',
        interval: 1,
        startDate: '2099-01-01',
        endDate: null,
        active: true,
        lastExecutionDate: '2099-01-01',
        nextOccurrenceDate: '2099-02-01',
      },
    ]
  })
}

it('la próxima fecha no puede repetir un vencimiento ya generado', async () => {
  saveRent()
  const { button, field } = openPanel({ ruleId: 'alquiler' })
  expect(button('Guardar').element.disabled).toBe(false)
  await field('startDate').setValue('2099-01-01')
  expect(button('Guardar').element.disabled).toBe(true)
})

it('si la regla avanza con el panel abierto, su próxima fecha la sigue y lo escrito se queda', async () => {
  saveRent()
  const { button, field } = openPanel({ ruleId: 'alquiler' })
  await field('amount').setValue('850')
  useFinancialStateStore().commitState((draft) => {
    draft.recurringRules[0].lastExecutionDate = '2099-02-01'
    draft.recurringRules[0].nextOccurrenceDate = '2099-03-01'
  })
  await flushPromises()

  expect(field('startDate').element.value).toBe('2099-03-01')
  expect(field('amount').element.value).toBe('850')
  expect(button('Guardar').element.disabled).toBe(false)
})
