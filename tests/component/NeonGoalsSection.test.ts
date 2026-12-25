import { mount, type DOMWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import NeonGoalsSection from '../../src/neon/sections/goals/NeonGoalsSection.vue'
import type { Goal } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { makeState } from '../helpers/state'

const COCHE: Goal = {
  id: 'coche',
  key: 'saving:coche',
  name: 'Coche',
  categoryId: 'cat-coche',
  targetAmount: 6000,
  targetYear: 2027,
  targetMonth: 3,
  monthlyAmount: 100,
}

let pinia: Pinia
let wrapper: ReturnType<typeof mount>

function mountSection() {
  wrapper = mount(NeonGoalsSection, {
    props: { isActive: true },
    global: { plugins: [pinia] },
    attachTo: document.body,
  })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 20) })
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      categories: [{ id: 'cat-coche', kind: 'saving', name: 'Coche', sortOrder: 0 }],
      goals: [COCHE],
    }),
  )
  mountSection()
})

afterEach(() => {
  wrapper.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function button(
  name: string,
  within: Pick<DOMWrapper<Element>, 'findAll'> = wrapper.get('#goals'),
) {
  const found = within.findAll('button').find((item) => item.text() === name)
  if (!found) throw new Error(`No button «${name}»`)
  return found
}

const goalNames = () => useFinancialStateStore().state.goals.map((goal) => goal.name)

describe('Objetivos: eliminar un objetivo', () => {
  it('pregunta antes de borrarlo y no lo borra si se cancela', async () => {
    await button('Editar').trigger('click')
    await button('Eliminar').trigger('click')
    expect(goalNames()).toEqual(['Coche'])

    const confirmation = wrapper.get('[role="alertdialog"]')
    await button('Cancelar', confirmation).trigger('click')
    expect(goalNames()).toEqual(['Coche'])

    await button('Eliminar').trigger('click')
    await button('Eliminar objetivo', confirmation).trigger('click')
    // At once: leaving the section while the panel slides out must not keep it.
    expect(goalNames()).toEqual([])
  })

  it('el panel sigue mostrando el objetivo mientras se cierra', async () => {
    await button('Editar').trigger('click')
    const panel = wrapper.get('dialog:has(#neon-goal-form)')
    await button('Eliminar').trigger('click')
    await button('Eliminar objetivo', wrapper.get('[role="alertdialog"]')).trigger('click')
    expect((panel.element as HTMLDialogElement).open).toBe(true)
    expect(panel.get('h2').text()).toBe('Coche')
  })
})

describe('Objetivos: categoría de ahorro plegada', () => {
  const category = () => wrapper.get('details')

  it('dice sin abrirla que el nombre es el de una categoría que ya existe', async () => {
    await button('Nuevo objetivo').trigger('click')
    expect(category().get('summary').text()).not.toContain('Coche')

    await wrapper.get('input[name="goalName"]').setValue('Coche')
    expect(category().attributes('open')).toBeUndefined()
    expect(category().get('summary').text()).toContain('Coche')
  })
})

describe('Objetivos: previsión del objetivo elegido', () => {
  it('dice cuándo se llega solo mientras el importe difiere del guardado', async () => {
    const forecast = () => wrapper.get('[data-goal-forecast]').text()
    const slider = wrapper.get<HTMLInputElement>('input[type="range"]')
    expect(forecast()).toBe('')

    slider.element.value = '500'
    await slider.trigger('input')
    // 6.000 € at 500 € a month from March 2026.
    expect(forecast()).toContain('mar 2027')

    await slider.trigger('change')
    expect(forecast()).toBe('')
  })
})

describe('Objetivos: crear', () => {
  it('pulsar dos veces mientras se guarda crea un solo objetivo', async () => {
    vi.spyOn(useSyncStore(), 'queueShown').mockReturnValue(new Promise(() => {}))
    await button('Nuevo objetivo').trigger('click')
    await wrapper.get('input[name="goalName"]').setValue('Moto')
    await wrapper.get('input[name="goalAmount"]').setValue('3000')
    const form = wrapper.get('form#neon-goal-form')
    await form.trigger('submit')
    await form.trigger('submit')

    expect(goalNames()).toEqual(['Coche', 'Moto'])
  })
})

describe('Objetivos: editar', () => {
  it('pulsar dos veces mientras se guarda lo guarda una vez', async () => {
    const published = vi
      .spyOn(useSyncStore(), 'publishShown')
      .mockReturnValue(new Promise(() => {}))
    await button('Editar').trigger('click')
    await wrapper.get('input[name="goalMonthly"]').setValue('137,50')
    const form = wrapper.get('form#neon-goal-form')
    await form.trigger('submit')
    await form.trigger('submit')

    expect(published).toHaveBeenCalledOnce()
  })
})

describe('Objetivos: aportación al editar', () => {
  it('guarda la aportación exacta escrita en el formulario', async () => {
    await button('Editar').trigger('click')
    await wrapper.get('input[name="goalMonthly"]').setValue('137,50')
    await wrapper.get('form#neon-goal-form').trigger('submit')
    expect(useFinancialStateStore().state.goals[0].monthlyAmount).toBe(137.5)
  })
})

/** A second goal, due later, on the desktop frame or below it. */
function mountTwoGoals(desktop: boolean) {
  wrapper.unmount()
  vi.stubGlobal('matchMedia', () => ({
    matches: desktop,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  useFinancialStateStore().commitState((draft) => {
    draft.goals.push({
      ...COCHE,
      id: 'viaje',
      key: 'saving:viaje',
      name: 'Viaje',
      targetYear: 2029,
    })
  })
  mountSection()
}

describe('Objetivos: sitio del panel en el orden de lectura', () => {
  it.each([
    { frame: 'escritorio', desktop: true, order: ['Coche', 'Viaje', 'panel'] },
    { frame: 'móvil', desktop: false, order: ['Coche', 'panel', 'Viaje'] },
  ])('en $frame', ({ desktop, order }) => {
    mountTwoGoals(desktop)
    const items = wrapper.findAll('[data-goal-column], [data-goal-selected]')
    expect(items.map((item) => item.attributes('data-goal-column') ?? 'panel')).toEqual(order)
  })

  it('al guardar un cambio que reordena los objetivos, el foco vuelve a «Editar»', async () => {
    vi.spyOn(useSyncStore(), 'publishShown').mockResolvedValue(true)
    mountTwoGoals(true)
    await wrapper.get('[data-goal-column="Viaje"]').trigger('click')
    const edit = button('Editar').element as HTMLElement
    edit.focus()
    await button('Editar').trigger('click')
    await button('6 meses').trigger('click')
    await wrapper.get('form#neon-goal-form').trigger('submit')

    await vi.waitFor(() => {
      expect(edit.isConnected).toBe(false)
      expect(document.activeElement?.hasAttribute('data-goal-edit')).toBe(true)
    })
  })
})
