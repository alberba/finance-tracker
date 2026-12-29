import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NeonWealthMonths from '../../src/neon/sections/wealth/NeonWealthMonths.vue'
import NeonWealthMonthsMobile from '../../src/neon/sections/wealth/NeonWealthMonthsMobile.vue'
import type { Month } from '../../src/lib/month'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useWealthStore } from '../../src/stores/wealth'
import { makeState } from '../helpers/state'

const WARNING = 'El cierre no incluirá lo que apuntes después en diciembre; podrás corregirlo.'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function openMonth(view: typeof NeonWealthMonths | typeof NeonWealthMonthsMobile, month: Month) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      accounts: [{ kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 }],
    }),
  )
  useWealthStore().setMonth(month)
  return mount(view, { global: { plugins: [pinia] } })
}

it.each([
  ['escritorio', NeonWealthMonths],
  ['móvil', NeonWealthMonthsMobile],
])(
  'en %s, cerrar o corregir el mes en curso avisa de que no incluirá lo que se apunte después',
  async (_, view) => {
    vi.setSystemTime(new Date('2026-12-31T12:00:00'))
    const wrapper = openMonth(view, 12)
    expect(wrapper.text()).toContain(WARNING)

    const button = (name: string) => wrapper.findAll('button').find((b) => b.text() === name)!
    await button('Cerrar diciembre').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(wrapper.text()).toContain('Diciembre cerrado')
    expect(wrapper.text()).not.toContain(WARNING)

    // On mobile the balance is typed in its sheet.
    if (view === NeonWealthMonthsMobile) await wrapper.get('[data-close-field]').trigger('click')
    await wrapper.get('input[aria-label="Saldo de Banco en diciembre"]').setValue('900')
    await nextTick()
    expect(button('Guardar cambios')).toBeDefined()
    expect(wrapper.text()).toContain(WARNING)
  },
)

it.each([
  ['un mes ya terminado', '2026-12-10T12:00:00', 11],
  ['el diciembre de otro año', '2027-12-10T12:00:00', 12],
] as const)('cerrar %s no avisa', (_, now, month) => {
  vi.setSystemTime(new Date(now))
  const wrapper = openMonth(NeonWealthMonths, month)
  expect(wrapper.findAll('button').some((b) => b.text().startsWith('Cerrar'))).toBe(true)
  expect(wrapper.text()).not.toContain('El cierre no incluirá')
})
