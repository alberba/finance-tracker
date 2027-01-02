import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, onMounted } from 'vue'

import { useReportDiagnostic } from '../../src/neon/reports/use-report-diagnostic'
import NeonBudgetSection from '../../src/neon/sections/budget/NeonBudgetSection.vue'
import {
  useNeonBudgetScreens,
  type BudgetScreen,
} from '../../src/neon/sections/budget/budget-screens'
import { plannedAmount } from '../../src/domain/budget/cells'
import { ALL_MONTHS, type Month } from '../../src/lib/month'
import type { State, Transaction } from '../../src/domain/model'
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

/** Presses a button and waits for what it saves. */
async function press(name: string): Promise<void> {
  const found = wrapper.findAll('button').find((item) => item.text() === name)
  if (!found) throw new Error(`Sin botón «${name}»`)
  await found.trigger('click')
  await flushPromises()
}

/** Opens one of the cover's entries, whose name carries its state too. */
function pressEntry(name: string): Promise<void> {
  const found = wrapper.findAll('button').find((item) => item.text().includes(name))
  if (!found) throw new Error(`Sin «${name}» en la portada`)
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
const limits = (categoryId: string, year = 2026) =>
  ALL_MONTHS.map((month) =>
    plannedAmount(useFinancialStateStore().budgetCells, categoryId, year, month),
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

describe('Hacer el presupuesto en móvil', () => {
  it('de una categoría se pasa a la siguiente, y la lista y lo guardado llevan lo tecleado', async () => {
    stubMobile()
    const ids = ['cat-ocio', 'cat-cenas']
    mountSection('prepare', {
      categories: ids.map((id, sortOrder) => ({ id, kind: 'expense', name: id, sortOrder })),
    })
    await nextTick()
    await wrapper.get('[data-prepare-group="expense"]').trigger('click')
    const sheet = wrapper.get('dialog[data-swap-panel]')
    const type = async (...keys: string[]) => {
      for (const key of keys) await sheet.get(`button[aria-label="${key}"]`).trigger('click')
    }
    const button = (text: string) => sheet.findAll('button').find((item) => item.text() === text)!
    await sheet.get('[data-prepare-row]').trigger('click')
    await flushPromises()
    await type('7', '5')
    await button('Siguiente').trigger('click')
    await flushPromises()
    await type('3', '0')
    await button('Listo').trigger('click')
    await flushPromises()

    expect(sheet.findAll('[data-prepare-row]').map((row) => row.text())).toEqual([
      expect.stringMatching(/75,00/),
      expect.stringMatching(/30,00/),
    ])
  })
})

describe('Presupuesto con la app abierta al cambiar de mes', () => {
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
})

describe('Revisar un mes a medias', () => {
  const back = async () => {
    wrapper.unmount()
    await nextTick()
    show()
  }
  const cells = (amount: number) =>
    ALL_MONTHS.map((month) => ({ categoryId: 'cat-ocio', year: 2026, month, amount }))

  it('lo decidido sobre un plan que cambió fuera no se conserva al volver', async () => {
    mountSection('review')
    await press('Subir')
    await wrapper.get('input[inputmode="decimal"]').setValue('160')
    await back()
    expect(wrapper.get<HTMLInputElement>('input[inputmode="decimal"]').element.value).toBe('160')

    useFinancialStateStore().commitState((draft) => (draft.budgetCells = cells(200)))
    await back()

    expect(wrapper.text()).toContain('0 de 1 revisadas')
  })

  it('lo ya aplicado no vuelve como pendiente al deshacerlo desde la portada', async () => {
    mountSection('review')
    await press('Subir')
    await press('Aplicar cambios')
    await press('Este mes')
    await useNeonBudgetScreens().reviewed?.undo()
    await flushPromises()

    await pressEntry('Revisar febrero')

    expect(wrapper.text()).toContain('0 de 1 revisadas')
  })

  it('lo aplicado al salir mientras se guarda tampoco vuelve al deshacerlo', async () => {
    mountSection('review')
    await press('Subir')
    let finish: (saved: boolean) => void = vi.fn()
    vi.spyOn(useSyncStore(), 'publishShown').mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    )
    await press('Aplicar cambios')
    await press('Este mes')
    finish(true)
    await flushPromises()
    await useNeonBudgetScreens().reviewed?.undo()

    await pressEntry('Revisar febrero')

    expect(wrapper.text()).toContain('0 de 1 revisadas')
  })

  /** Decides on the desktop screen, by category, and goes to the mobile cover. */
  async function leaveDecided(choices: Record<string, string>): Promise<void> {
    const ids = ['cat-ocio', 'cat-cenas']
    mountSection('review', {
      categories: ids.map((id, sortOrder) => ({ id, kind: 'expense', name: id, sortOrder })),
      budgetCells: ids.flatMap((categoryId) => cells(100).map((cell) => ({ ...cell, categoryId }))),
      transactions: ids.map(lastNovember),
    })
    for (const [id, choice] of Object.entries(choices)) {
      const group = wrapper.get(`[aria-label="Qué hacer con el presupuesto de ${id}"]`)
      await group
        .findAll('button')
        .find((button) => button.text() === choice)!
        .trigger('click')
    }
    await press('Este mes')
    wrapper.unmount()
    stubMobile()
    show()
  }
  const closing = () => wrapper.find('section[aria-label="Cierre del mes"]')

  it('en móvil, «Aceptar» aplica las sugerencias que enseña: ni lo que se deja ni lo que está a medias', async () => {
    await leaveDecided({ 'cat-ocio': 'Mantener', 'cat-cenas': 'Subir' })
    expect(closing().text()).toContain('cat-cenas: 100 → 0 €')
    expect(closing().text()).not.toContain('cat-ocio')

    await press('Aceptar')

    expect(limits('cat-ocio')).toEqual(Array(12).fill(100))
    expect(limits('cat-cenas')).toEqual([100, 100, ...Array(10).fill(0)])
    await press('Deshacer')
    expect(closing().text()).not.toContain('cat-ocio')
    await pressEntry('Revisar febrero')
    expect(wrapper.text()).toContain('1 por revisar')
  })

  it('en móvil, si todas las sugerencias se dejan como están, la portada no ofrece aceptarlas', async () => {
    await leaveDecided({ 'cat-ocio': 'Mantener', 'cat-cenas': 'Mantener' })

    expect(closing().exists()).toBe(false)
    expect(wrapper.text()).toContain('Revisar febrero')
  })
})

describe('Preparar un mes que cambia en otro dispositivo', () => {
  const ids = ['cat-ocio', 'cat-cenas']
  const cells = (amounts: number[]) =>
    ids.map((categoryId, index) => ({
      categoryId,
      year: 2026,
      month: 4 as Month,
      amount: amounts[index],
    }))
  const arrive = async (amounts: number[]) => {
    useFinancialStateStore().commitState((draft) => (draft.budgetCells = cells(amounts)))
    await nextTick()
  }
  const inputs = () => wrapper.findAll<HTMLInputElement>('input[inputmode="decimal"]')
  const april = () => ids.map((id) => limits(id)[3])
  const open = () =>
    mountSection('prepare', {
      categories: ids.map((id, sortOrder) => ({ id, kind: 'expense', name: id, sortOrder })),
      budgetCells: cells([100, 100]),
    })

  it('lo escrito se conserva sin pisar lo que no se tocó', async () => {
    open()
    await press('En blanco')
    await inputs()[0].setValue('135')
    await press('Este mes')
    await arrive([100, 250])

    await pressEntry('Preparar abril')
    await press('Guardar presupuesto')

    expect(april()).toEqual([135, 250])
  })

  it('lo que se cambió fuera después de escribirlo gana al volver', async () => {
    open()
    await inputs()[0].setValue('135')
    await press('Este mes')
    await arrive([200, 100])

    await pressEntry('Preparar abril')
    await press('Guardar presupuesto')

    expect(april()).toEqual([200, 100])
  })

  it('una categoría que llega con su plan no se pone a cero', async () => {
    open()
    await press('En blanco')
    useFinancialStateStore().commitState((draft) => {
      draft.categories.push({ id: 'cat-gas', kind: 'expense', name: 'Gas', sortOrder: 2 })
      draft.budgetCells.push({ categoryId: 'cat-gas', year: 2026, month: 4, amount: 80 })
    })
    await nextTick()

    await press('Guardar presupuesto')

    expect(limits('cat-gas')[3]).toBe(80)
  })

  it('una vez guardado, lo escrito ya no vuelve a escribirse', async () => {
    open()
    await inputs()[0].setValue('135')
    await press('Guardar presupuesto')
    await arrive([200, 100])

    await press('Guardar presupuesto')

    expect(april()).toEqual([200, 100])
  })
})

describe('Presupuesto entre dos años', () => {
  const plan = (categoryId: string, year: number, amount: number, months = ALL_MONTHS) =>
    months.map((month) => ({ categoryId, year, month, amount }))
  const spent = (categoryId: string, date: string, amount: number): Transaction => ({
    ...lastNovember(categoryId),
    id: `${categoryId}-${date}`,
    date,
    month: Number(date.slice(5, 7)) as Month,
    amount,
  })
  /** Ocio spends 60 € a month, all through 2026. */
  const ocio2026 = ALL_MONTHS.map((month) =>
    spent('cat-ocio', `2026-${String(month).padStart(2, '0')}-10`, 60),
  )
  const accounts = [{ id: 'cuenta', kind: 'cash' as const, name: 'Cuenta', openingBalance: 0 }]

  it('en diciembre se prepara enero del año siguiente, sin cambiar de año', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12))
    mountSection('month', { accounts, transactions: ocio2026 })

    await pressEntry('Preparar enero')
    expect(title()).toBe('Presupuesto de enero')
    await wrapper.get('input[inputmode="decimal"]').setValue('135')
    await press('Guardar presupuesto')

    expect(limits('cat-ocio', 2027)).toEqual([135, ...Array(11).fill(0)])
    expect(limits('cat-ocio')).toEqual(Array(12).fill(100))
    expect(useFinancialStateStore().year).toBe(2026)
    await press('Este mes')
    expect(wrapper.text()).toContain('Enero preparado')
  })

  it('en diciembre, un enero que no se guarda no queda preparado', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12))
    mountSection('month', { accounts, transactions: ocio2026 })
    await pressEntry('Preparar enero')
    const input = wrapper.get<HTMLInputElement>('input[inputmode="decimal"]')
    await input.setValue('135')

    vi.mocked(useSyncStore().publishShown).mockResolvedValueOnce(false)
    await press('Guardar presupuesto')

    expect(input.element.value).toBe('135')
    expect(wrapper.text()).not.toContain('Guardado')
    await press('Este mes')
    expect(wrapper.text()).toContain('Preparar enero')
  })

  it('en enero, una revisión de diciembre que no se guarda se puede volver a aplicar', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12))
    mountSection('review', {
      year: 2027,
      accounts,
      transactions: ocio2026,
      budgetCells: [...plan('cat-ocio', 2026, 100), ...plan('cat-ocio', 2027, 100)],
    })
    await press('Bajar')

    vi.mocked(useSyncStore().publishShown).mockResolvedValueOnce(false)
    // The State goes back to what is saved, as the repaint does.
    vi.spyOn(useSyncStore(), 'repaintSaved').mockImplementationOnce(async () => {
      useFinancialStateStore().commitState((draft) => {
        draft.budgetCells = [...plan('cat-ocio', 2026, 100), ...plan('cat-ocio', 2027, 100)]
      })
    })
    await press('Aplicar cambios')
    expect(wrapper.text()).not.toContain('Aplicado de enero a diciembre')

    await press('Aplicar cambios')
    expect(limits('cat-ocio', 2027)).toEqual(Array(12).fill(60))
    expect(wrapper.text()).toContain('Aplicado de enero a diciembre')
  })

  it('en diciembre, preparar enero parte de lo que ya tenga guardado', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12))
    mountSection('prepare', {
      budgetCells: [...plan('cat-ocio', 2026, 100), ...plan('cat-ocio', 2027, 80, [1])],
    })

    const input = wrapper.get<HTMLInputElement>('input[inputmode="decimal"]')
    expect(input.element.value).toBe('80')
  })

  it('en enero se revisa diciembre y los cambios van al año nuevo entero', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12))
    mountSection('month', {
      year: 2027,
      accounts,
      transactions: ocio2026,
      budgetCells: [...plan('cat-ocio', 2026, 100), ...plan('cat-ocio', 2027, 100)],
    })

    await pressEntry('Revisar diciembre')
    expect(title()).toBe('Revisar diciembre')
    expect(reportedSection()).toMatchObject({ subview: 'review', year: 2026, month: 12 })
    await press('Bajar')
    let release: (saved: boolean) => void = () => {}
    vi.mocked(useSyncStore().publishShown).mockReturnValueOnce(
      new Promise((resolve) => (release = resolve)),
    )
    await press('Aplicar cambios')
    // What is being saved stays in its place, not among the ones in order.
    expect(wrapper.text()).not.toContain('en orden')
    release(true)
    await flushPromises()

    expect(limits('cat-ocio', 2027)).toEqual(Array(12).fill(60))
    expect(limits('cat-ocio')).toEqual(Array(12).fill(100))
    // What was just applied stays in its place, not among the ones in order.
    expect(wrapper.text()).not.toContain('en orden')
    await press('Deshacer')
    expect(limits('cat-ocio', 2027)).toEqual(Array(12).fill(100))
  })

  it('en enero y sin plan del año nuevo, aplicar la revisión copia también el resto del plan', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12))
    mountSection('review', {
      year: 2027,
      accounts,
      categories: [
        { id: 'cat-ocio', kind: 'expense', name: 'Ocio', sortOrder: 0 },
        { id: 'nomina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      ],
      transactions: ocio2026,
      budgetCells: [...plan('cat-ocio', 2026, 100), ...plan('nomina', 2026, 2000)],
    })
    expect(wrapper.text()).toContain('se copia también el plan de 2026')

    await press('Bajar')
    await press('Aplicar cambios')
    expect(limits('cat-ocio', 2027)).toEqual(Array(12).fill(60))
    expect(limits('nomina', 2027)).toEqual(Array(12).fill(2000))

    await press('Deshacer')
    expect(limits('nomina', 2027)).toEqual(Array(12).fill(0))
  })

  it('con enero ya preparado, revisar diciembre rellena el resto del año y respeta enero', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12))
    mountSection('review', {
      year: 2027,
      accounts,
      categories: ['cat-ocio', 'cat-casa'].map((id, sortOrder) => ({
        id,
        kind: 'expense',
        name: id,
        sortOrder,
      })),
      transactions: ocio2026,
      budgetCells: [
        ...plan('cat-ocio', 2026, 100),
        ...plan('cat-casa', 2026, 650),
        ...plan('cat-ocio', 2027, 135, [1]),
        ...plan('cat-casa', 2027, 650, [1]),
      ],
    })

    await pressEntry('en orden')
    await press('Bajar')
    await wrapper.get('input[inputmode="decimal"]').setValue('60')
    expect(wrapper.text()).toContain('Los meses con otro importe no cambian.')
    await press('Aplicar cambios')

    expect(limits('cat-ocio', 2027)).toEqual([135, ...Array(11).fill(60)])
    expect(limits('cat-casa', 2027)).toEqual(Array(12).fill(650))
    await press('Deshacer')
    expect(limits('cat-casa', 2027)).toEqual([650, ...Array(11).fill(0)])
    expect(limits('cat-ocio', 2027)).toEqual([135, ...Array(11).fill(0)])
  })

  it('en enero, preparar febrero no arrastra un gasto anual: mira el diciembre anterior', async () => {
    vi.setSystemTime(new Date(2027, 0, 5, 12))
    mountSection('prepare', {
      year: 2027,
      accounts,
      transactions: ocio2026,
      budgetCells: [...plan('cat-ocio', 2026, 60), ...plan('cat-ocio', 2027, 600, [1])],
    })

    const input = wrapper.get<HTMLInputElement>('input[inputmode="decimal"]')
    expect(input.element.value).toBe('60')
  })

  it('un gasto anual no se reparte entre los meses, y el mensual sigue con su sugerencia', async () => {
    stubMobile()
    vi.setSystemTime(new Date(2026, 1, 5, 12))
    mountSection('month', {
      accounts,
      categories: ['Seguro', 'Ocio'].map((name, sortOrder) => ({
        id: name,
        kind: 'expense',
        name,
        sortOrder,
      })),
      budgetCells: [...plan('Seguro', 2026, 600, [1]), ...plan('Ocio', 2026, 100)],
      transactions: ['Seguro', 'Ocio'].flatMap((id) => [
        spent(id, '2025-10-10', 10),
        spent(id, '2026-01-10', id === 'Seguro' ? 600 : 150),
      ]),
    })

    await press('Aceptar')

    expect(limits('Seguro')).toEqual([600, ...Array(11).fill(0)])
    expect(limits('Ocio')).toEqual([100, ...Array(11).fill(50)])
  })
})
