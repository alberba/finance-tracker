import { mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, onMounted } from 'vue'

import { useReportDiagnostic } from '../../src/neon/reports/use-report-diagnostic'
import NeonBudgetSection from '../../src/neon/sections/budget/NeonBudgetSection.vue'
import {
  useNeonBudgetScreens,
  type BudgetScreen,
} from '../../src/neon/sections/budget/budget-screens'
import { plannedAmount } from '../../src/lib/budget-cells'
import { ALL_MONTHS, type Month } from '../../src/lib/month'
import type { State, Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { useUiStore } from '../../src/stores/ui'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

let pinia: ReturnType<typeof createTestPinia>
let wrapper: ReturnType<typeof mount>

function show(): void {
  wrapper = mount(NeonBudgetSection, {
    props: { isActive: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
}

/** The first movement of a category: with it, February closes with three complete months. */
const lastNovember = (categoryId: string): Transaction => ({
  id: `noviembre-${categoryId}`,
  date: '2025-11-10',
  month: 11,
  type: 'expense',
  accountId: 'cuenta',
  categoryId,
  description: 'Noviembre',
  amount: 10,
})

function mountSection(screen: BudgetScreen, patch: Partial<State> = {}): void {
  pinia = createTestPinia()
  setActivePinia(pinia)
  // Without a client runtime nothing is queued, and the screen would go back.
  vi.spyOn(useSyncStore(), 'publishShown').mockResolvedValue(true)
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
      transactions: [lastNovember('cat-ocio')],
      ...patch,
    }),
  )
  useNeonBudgetScreens().go(screen)
  show()
}

/** The mobile frame: no `min-width` query matches. */
function stubMobile(): void {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function press(name: string): Promise<void> {
  const found = wrapper.findAll('button').find((item) => item.text() === name)
  if (!found) throw new Error(`Sin botón «${name}»`)
  return found.trigger('click')
}

/** What a report sent from the screen would say of it. */
function reportedSection() {
  useUiStore().setActiveSection('budget')
  document.documentElement.dataset.financeReady = 'true'
  let section: unknown
  const Reporter = defineComponent({
    setup() {
      const { capture } = useReportDiagnostic()
      onMounted(() => (section = capture().section))
      return () => null
    },
  })
  mount(Reporter, { global: { plugins: [pinia] } }).unmount()
  delete document.documentElement.dataset.financeReady
  return section
}

/** The twelve monthly limits of a category, from January. */
const limits = (categoryId: string) =>
  ALL_MONTHS.map((month) =>
    plannedAmount(useFinancialStateStore().budgetCells, categoryId, 2026, month),
  )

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
  vi.unstubAllGlobals()
})

const title = () => wrapper.get('#budget-title').text()

describe('Presupuesto con la app abierta al cambiar de mes', () => {
  it('«Este mes» pasa al mes nuevo', async () => {
    mountSection('month')
    expect(wrapper.text()).toContain('Marzo 2026 · día 31 de 31')

    await returnNextMonth()

    expect(wrapper.text()).toContain('Abril 2026 · día 1 de 30')
  })

  it('en móvil, el cierre pasa al mes nuevo y «Aceptar» no toca un mes cerrado', async () => {
    stubMobile()
    mountSection('month')
    const closing = () => wrapper.get('section[aria-label="Cierre del mes"]').text()
    expect(closing()).toContain('Febrero cerrado')

    await returnNextMonth()
    expect(closing()).toContain('Marzo cerrado')
    await press('Aceptar')

    // Nothing spent: the suggestion is 0 €, from April on.
    expect(limits('cat-ocio')).toEqual([100, 100, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('en móvil, lo decidido y deshecho para un mes no se aplica al siguiente', async () => {
    stubMobile()
    const ids = ['cat-ocio', 'cat-cenas']
    mountSection('month', {
      accounts: [{ id: 'cuenta', kind: 'cash', name: 'Cuenta', openingBalance: 0 }],
      categories: ids.map((id, sortOrder) => ({ id, kind: 'expense', name: id, sortOrder })),
      budgetCells: ids.flatMap((categoryId) =>
        ALL_MONTHS.map((month) => ({ categoryId, year: 2026, month, amount: 100 })),
      ),
      // Over budget on average until February, within it once March counts.
      transactions: [
        ...ids.map(lastNovember),
        ...([12, 1, 2] as const).map((month) => ({
          id: `cena-${month}`,
          date: `${month === 12 ? 2025 : 2026}-${String(month).padStart(2, '0')}-10`,
          month,
          type: 'expense' as const,
          accountId: 'cuenta',
          categoryId: 'cat-cenas',
          description: 'Cena',
          amount: 130,
        })),
      ],
    })
    await press('Aceptar')
    expect(limits('cat-cenas')[2]).toBe(130)
    await vi.waitFor(() => expect(wrapper.text()).toContain('Febrero revisado'))
    await press('Deshacer')
    await vi.waitFor(() => expect(wrapper.text()).toContain('Febrero cerrado'))

    await returnNextMonth()
    await press('Aceptar')

    expect(limits('cat-ocio')[3]).toBe(0)
    expect(limits('cat-cenas')).toEqual(Array(12).fill(100))
  })

  it('preparar un mes conserva lo escrito si se sale a Suscripciones y se vuelve', async () => {
    mountSection('prepare')
    const before = title()
    await wrapper.get('input[inputmode="decimal"]').setValue('135')

    wrapper.unmount()
    await returnNextMonth()
    show()

    expect(title()).toBe(before)
    expect(wrapper.get<HTMLInputElement>('input[inputmode="decimal"]').element.value).toBe('135')
  })

  it('revisar un mes sigue en ese mes, también en lo que cuenta un reporte', async () => {
    mountSection('review')
    const before = title()
    expect(before.toLowerCase()).toContain('febrero')

    await returnNextMonth()

    expect(title()).toBe(before)
    expect(reportedSection()).toMatchObject({ subview: 'review', year: 2026, month: 2 })
  })
})
