import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it } from 'vitest'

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
  const wrapper = mount(NeonCategoryList, {
    global: { plugins: [pinia] },
    props: {
      title: 'Gastos',
      noun: 'de gastos',
      kind: 'expense',
      tags: useSettingsStore().viewModel.expenseCategories,
    },
  })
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
