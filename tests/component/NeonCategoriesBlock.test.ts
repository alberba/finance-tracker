import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'

import NeonCategoriesBlock from '../../src/neon/sections/settings/NeonCategoriesBlock.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'

it('la categoría de ahorro que crea un objetivo se gestiona en la lista «Ahorro»', () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.categories = [
      { id: 'casa', kind: 'expense', name: 'Casa', sortOrder: 0 },
      { id: 'viaje', kind: 'saving', name: 'Viaje', sortOrder: 0 },
    ]
  })
  const wrapper = mount(NeonCategoriesBlock, { global: { plugins: [pinia] } })

  const saving = wrapper.get('ol[aria-label="Categorías de ahorro"]')
  expect(saving.findAll('[data-category]').map((row) => row.text())).toEqual([
    expect.stringContaining('Viaje'),
  ])
  wrapper.unmount()
})
