import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NeonBudgetSection from '../../src/neon/sections/budget/NeonBudgetSection.vue'
import {
  useNeonBudgetScreens,
  type BudgetScreen,
} from '../../src/neon/sections/budget/budget-screens'
import type { Month } from '../../src/lib/month'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

let wrapper: ReturnType<typeof mount>

function mountSection(screen: BudgetScreen): void {
  const pinia = createTestPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      categories: [{ id: 'cat-ocio', kind: 'expense', name: 'Ocio', sortOrder: 0 }],
      budgetCells: Array.from({ length: 12 }, (_, index) => ({
        categoryId: 'cat-ocio',
        year: 2026,
        month: (index + 1) as Month,
        amount: 100,
      })),
    }),
  )
  useNeonBudgetScreens().go(screen)
  wrapper = mount(NeonBudgetSection, {
    props: { isActive: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
}

/** The app stays in the background past midnight and is opened again on 1 April. */
async function returnNextMonth(): Promise<void> {
  vi.setSystemTime(new Date(2026, 3, 1, 9))
  window.dispatchEvent(new Event('focus'))
  await nextTick()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 31, 22) })
})

afterEach(() => {
  wrapper.unmount()
  vi.useRealTimers()
})

const title = () => wrapper.get('#budget-title').text()

describe('Presupuesto con la app abierta al cambiar de mes', () => {
  it('«Este mes» pasa al mes nuevo', async () => {
    mountSection('month')
    expect(wrapper.text()).toContain('Marzo 2026 · día 31 de 31')

    await returnNextMonth()

    expect(wrapper.text()).toContain('Abril 2026 · día 1 de 30')
  })

  it('preparar un mes sigue en ese mes y conserva lo escrito', async () => {
    mountSection('prepare')
    const before = title()
    expect(before.toLowerCase()).toContain('abril')
    const amount = wrapper.get<HTMLInputElement>('input[inputmode="decimal"]')
    await amount.setValue('135')

    await returnNextMonth()

    expect(title()).toBe(before)
    expect(wrapper.get<HTMLInputElement>('input[inputmode="decimal"]').element.value).toBe('135')
  })

  it('revisar un mes sigue en ese mes', async () => {
    mountSection('review')
    const before = title()
    expect(before.toLowerCase()).toContain('febrero')

    await returnNextMonth()

    expect(title()).toBe(before)
  })
})
