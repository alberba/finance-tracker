import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { h, nextTick } from 'vue'

import NeonCategoryList from '../../src/neon/sections/settings/NeonCategoryList.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSettingsStore } from '../../src/stores/settings'
import { useSyncStore } from '../../src/stores/sync'

let pinia: ReturnType<typeof createPinia>
let unmount = (): void => undefined

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.categories = [
      { id: 'casa', kind: 'expense', name: 'Casa', sortOrder: 0 },
      { id: 'ocio', kind: 'expense', name: 'Ocio', sortOrder: 1 },
    ]
  })
})

afterEach(() => unmount())

/** This device's storage takes every write. */
const openStorage = () => vi.spyOn(useSyncStore(), 'publishShown').mockResolvedValue(true)

/** The browser denies its storage: the startup fails and nothing can be queued. */
const denyStorage = () =>
  useSyncStore()
    .init('sin-almacenamiento')
    .catch(() => undefined)

function toastElement(): HTMLElement {
  const toast = document.createElement('div')
  toast.id = 'toast'
  document.body.append(toast)
  onTestFinished(() => toast.remove())
  return toast
}

function open(name: string) {
  const list = () =>
    h(NeonCategoryList, {
      title: 'Gastos',
      noun: 'de gastos',
      kind: 'expense',
      tags: useSettingsStore().viewModel.expenseCategories,
    })
  const wrapper = mount(list, { attachTo: document.body, global: { plugins: [pinia] } })
  unmount = () => wrapper.unmount()
  const row = wrapper.get(`[data-category="${name}"]`)
  const button = (label: string) => row.findAll('button').find((item) => item.text() === label)!
  return { wrapper, row, button }
}

const category = (id: string) =>
  useFinancialStateStore().state.categories.find((item) => item.id === id)

it('un solo «Guardar» aplica el nombre y el emoji', async () => {
  openStorage()
  const { row, button } = open('Ocio')
  await row.get('[aria-expanded]').trigger('click')
  await row.get('[aria-label="Nombre de Ocio"]').setValue('Planes')
  await row.get('[aria-label="Emoji de Ocio"]').setValue('🎈')
  await button('Guardar').trigger('click')
  await flushPromises()

  expect(category('ocio')).toMatchObject({ name: 'Planes', emoji: '🎈' })
})

it('«Guardar» pulsado dos veces guarda una', async () => {
  const publish = openStorage()
  const { row, button } = open('Ocio')
  await row.get('[aria-expanded]').trigger('click')
  await row.get('[aria-label="Nombre de Ocio"]').setValue('Planes')
  await row.get('[aria-label="Emoji de Ocio"]').setValue('🎈')
  const save = button('Guardar')
  void save.trigger('click')
  void save.trigger('click')
  await flushPromises()

  // The name and the emoji, once each.
  expect(publish).toHaveBeenCalledTimes(2)
})

it('con un nombre repetido no cambia el emoji y la fila sigue abierta', async () => {
  const { row, button } = open('Ocio')
  await row.get('[aria-expanded]').trigger('click')
  await row.get('[aria-label="Nombre de Ocio"]').setValue('Casa')
  await row.get('[aria-label="Emoji de Ocio"]').setValue('🎈')
  await button('Guardar').trigger('click')

  expect(category('ocio')).toMatchObject({ name: 'Ocio' })
  expect(category('ocio')?.emoji).toBeUndefined()
  expect(row.find('[aria-label="Nombre de Ocio"]').exists()).toBe(true)
})

it('subir una categoría hasta el principio deja el foco en «Bajar»', async () => {
  openStorage()
  useFinancialStateStore().commitState((draft) => {
    draft.categories.push({ id: 'viajes', kind: 'expense', name: 'Viajes', sortOrder: 2 })
  })
  const { row } = open('Viajes')
  await row.get('[aria-expanded]').trigger('click')
  const up = row.get<HTMLButtonElement>('[aria-label="Subir Viajes"]')
  up.element.focus()

  await up.trigger('click')
  await nextTick()
  expect(document.activeElement).toBe(up.element)

  await up.trigger('click')
  await nextTick()
  expect(document.activeElement).toBe(row.get('[aria-label="Bajar Viajes"]').element)
})

it('sin almacenamiento local, la categoría nueva no se da por guardada y sigue escrita', async () => {
  const toast = toastElement()
  await denyStorage()
  const { wrapper } = open('Ocio')
  const field = wrapper.get<HTMLInputElement>('[aria-label="Nueva categoría de gastos"]')
  await field.setValue('Viajes')
  await wrapper
    .findAll('button')
    .find((item) => item.text() === 'Añadir')!
    .trigger('click')
  await flushPromises()

  expect(toast.textContent).toBe('No se pudo guardar la categoría.')
  expect(field.element.value).toBe('Viajes')
  expect(wrapper.find('[data-category="Viajes"]').exists()).toBe(false)
})

it('sin almacenamiento local, un cambio de nombre no guardado deja la fila abierta como estaba', async () => {
  const toast = toastElement()
  await denyStorage()
  const { row, button } = open('Ocio')
  await row.get('[aria-expanded]').trigger('click')
  await row.get('[aria-label="Nombre de Ocio"]').setValue('Planes')
  await button('Guardar').trigger('click')
  await flushPromises()

  expect(toast.textContent).toBe('No se pudo guardar la categoría.')
  expect(row.get<HTMLInputElement>('[aria-label="Nombre de Ocio"]').element.value).toBe('Planes')
})
