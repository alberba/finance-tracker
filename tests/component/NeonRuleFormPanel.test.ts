import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { h, ref } from 'vue'

import NeonRuleFormPanel from '../../src/neon/sections/settings/NeonRuleFormPanel.vue'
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

function openPanel() {
  const open = ref(true)
  const wrapper = mount(
    () =>
      h(NeonRuleFormPanel, {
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

it('la categoría que llega con el panel abierto queda elegida y la regla se puede crear', async () => {
  useFinancialStateStore().commitState((draft) => {
    draft.categories = []
  })
  const { button, field } = openPanel()
  await field('description').setValue('Alquiler')
  await field('amount').setValue('800')
  useFinancialStateStore().commitState((draft) => {
    draft.categories = [{ id: 'piso', kind: 'expense', name: 'Piso', sortOrder: 0 }]
  })
  await flushPromises()

  expect(field('category').element.value).toBe('piso')
  expect(button('Crear regla').element.disabled).toBe(false)
})

it('con una sola cuenta, el ahorro dice que falta otra a la que llevarlo', async () => {
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = draft.accounts.slice(0, 1)
  })
  const { wrapper, button } = openPanel()
  await button('Ahorro').trigger('click')

  expect(wrapper.get('[name="destinationAccountId"]').text()).toBe(
    'Necesitas otra cuenta de efectivo',
  )
  expect(button('Crear regla').element.disabled).toBe(true)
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
