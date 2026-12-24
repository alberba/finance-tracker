import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, type Component } from 'vue'

import { ALL_MONTHS } from '../../src/lib/month'
import { useYearTurn } from '../../src/neon/app/use-year-turn'
import NeonBudgetSection from '../../src/neon/sections/budget/NeonBudgetSection.vue'
import {
  useNeonBudgetScreens,
  type BudgetScreen,
} from '../../src/neon/sections/budget/budget-screens'
import NeonWealthSection from '../../src/neon/sections/wealth/NeonWealthSection.vue'
import { useNeonWealthScreens } from '../../src/neon/sections/wealth/wealth-screens'
import type { SectionId } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

let wrapper: ReturnType<typeof mount>

/** The workspace with one section open, on the year 2026. */
function open(id: SectionId, section: Component, prepare: () => void = () => {}): void {
  const pinia = createTestPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      accounts: [{ id: 'cuenta', kind: 'cash', name: 'Cuenta', openingBalance: 0 }],
      categories: [{ id: 'cat-ocio', kind: 'expense', name: 'Ocio', sortOrder: 0 }],
      budgetCells: ALL_MONTHS.map((month) => ({
        categoryId: 'cat-ocio',
        year: 2026,
        month,
        amount: 100,
      })),
      transactions: [
        {
          id: 'cine',
          date: '2026-01-10',
          month: 1,
          type: 'expense',
          accountId: 'cuenta',
          categoryId: 'cat-ocio',
          description: 'Cine',
          amount: 20,
        },
      ],
    }),
  )
  useUiStore().setActiveSection(id)
  prepare()
  const Workspace = defineComponent({
    setup() {
      useYearTurn()
      return () => h(section, { isActive: true })
    },
  })
  wrapper = mount(Workspace, { global: { plugins: [pinia] }, attachTo: document.body })
}
const openBudget = (screen: BudgetScreen) =>
  open('budget', NeonBudgetSection, () => useNeonBudgetScreens().go(screen))

async function returnNextYear(): Promise<void> {
  vi.setSystemTime(new Date(2027, 0, 1, 9))
  window.dispatchEvent(new Event('focus'))
  await nextTick()
  await nextTick()
}

const year = () => useFinancialStateStore().year

describe('la app abierta al cambiar de año', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 22) })
  })

  afterEach(() => {
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('pasa al año nuevo', async () => {
    openBudget('month')

    await returnNextYear()

    expect(year()).toBe(2027)
    expect(wrapper.text()).toContain('Enero 2027 · día 1 de 31')
    expect(useUiStore().ui).toMatchObject({ snapshotMonth: 1, investmentMonth: 1 })
  })

  it('respeta otro año elegido en Configuración', async () => {
    openBudget('month')
    useFinancialStateStore().commitState((draft) => (draft.year = 2025))

    await returnNextYear()

    expect(year()).toBe(2025)
  })

  it('«Revisar» conserva su mes y lo decidido, y se aplica a su año', async () => {
    openBudget('review')
    const title = () => wrapper.get('#budget-title').text()
    const before = title()
    expect(before.toLowerCase()).toContain('noviembre')
    const press = (name: string) =>
      wrapper
        .findAll('button')
        .find((button) => button.text() === name)!
        .trigger('click')
    await press('Bajar')

    await returnNextYear()

    expect(year()).toBe(2027)
    expect(title()).toBe(before)
    await press('Aplicar cambios')
    // Nothing spent since January: 0 €, only in December.
    const { budgetCells } = useFinancialStateStore()
    expect(budgetCells.map(({ year, amount }) => [year, amount])).toEqual(
      ALL_MONTHS.map((month) => [2026, month === 12 ? 0 : 100]),
    )
  })

  it('«Preparar» conserva su mes y lo escrito', async () => {
    vi.setSystemTime(new Date(2026, 10, 30, 22))
    window.dispatchEvent(new Event('focus'))
    openBudget('prepare')
    const title = wrapper.get('#budget-title').text()
    await wrapper.get('input[inputmode="decimal"]').setValue('135')

    await returnNextYear()

    expect(wrapper.get('#budget-title').text()).toBe(title)
    expect(wrapper.get<HTMLInputElement>('input[inputmode="decimal"]').element.value).toBe('135')
  })

  it('un plan anual a medio escribir retiene el año hasta salir de «El año»', async () => {
    openBudget('year')

    await returnNextYear()
    expect(year()).toBe(2026)

    useNeonBudgetScreens().go('month')
    await nextTick()
    await nextTick()
    expect(year()).toBe(2027)
  })

  it('un cierre a medio escribir retiene el año hasta descartarlo', async () => {
    open('wealth', NeonWealthSection, () => useNeonWealthScreens().go('months'))
    const field = () => wrapper.get<HTMLInputElement>('input[inputmode="decimal"]')
    await field().setValue('1500')

    await returnNextYear()
    expect(year()).toBe(2026)
    expect(field().element.value).toBe('1500')

    await field().setValue('')
    await nextTick()
    expect(year()).toBe(2027)
  })
})
