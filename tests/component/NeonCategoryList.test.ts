import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'

import NeonCategoryList from '../../src/neon/sections/settings/NeonCategoryList.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSettingsStore } from '../../src/stores/settings'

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
  return { row, button }
}

const category = (id: string) =>
  useFinancialStateStore().state.categories.find((item) => item.id === id)

it('un solo «Guardar» aplica el nombre y el emoji', async () => {
  const { row, button } = open('Ocio')
  await row.get('[aria-expanded]').trigger('click')
  await row.get('[aria-label="Nombre de Ocio"]').setValue('Planes')
  await row.get('[aria-label="Emoji de Ocio"]').setValue('🎈')
  await button('Guardar').trigger('click')

  expect(category('ocio')).toMatchObject({ name: 'Planes', emoji: '🎈' })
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

it('sin almacenamiento local avisa de que la categoría nueva no se ha guardado', async () => {
  // Nobody opened this device's storage: the sync store has nowhere to queue the create.
  const toast = document.createElement('div')
  toast.id = 'toast'
  document.body.append(toast)
  open('Ocio')
  const close = unmount
  unmount = () => {
    close()
    toast.remove()
  }

  useSettingsStore().addCategory('expense', 'Viajes')

  await vi.waitFor(() => expect(toast.textContent).toBe('No se pudo guardar la categoría.'))
})
