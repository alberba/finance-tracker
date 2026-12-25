import { mount, type DOMWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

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

describe('Objetivos: el mes en curso', () => {
  it('el formulario pide lo mismo que ofrece el objetivo seleccionado', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.goals[0].createdAt = '2026-01-10T10:00:00.000Z'
    })
    await nextTick()
    // 6.000 € from March, still without its saving, to March of next year: 13 months.
    expect(wrapper.get('[data-goal-selected]').text()).toMatch(/Subir a 462\s€/)

    await button('Editar').trigger('click')
    expect(wrapper.get('#neon-goal-form').text()).toMatch(/Apartar\s+462\s€/)
  })
})

describe('Objetivos: repartir el ahorro', () => {
  it('lee y guarda las aportaciones con sus céntimos, y lo que queda cuadra', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.goals[0].monthlyAmount = 250.5
      draft.goals.push({ ...COCHE, id: 'moto', key: 'saving:moto', name: 'Moto' })
    })
    await nextTick()
    await button('Repartir el ahorro').trigger('click')
    const share = (name: string) =>
      wrapper.get<HTMLInputElement>(`input[aria-label="Al mes para ${name}"]`)
    const rest = () => wrapper.get('[data-split-rest]').text()

    expect(wrapper.get<HTMLInputElement>('input[name="splitTotal"]').element.value).toBe('350,50')
    expect(share('Coche').element.value).toBe('250,50')
    expect(rest()).toMatch(/^Sin asignar\s*0\s€$/)

    await share('Moto').setValue('99,75')
    expect(rest()).toMatch(/^Sin asignar\s*0,25\s€$/)
    await wrapper.get('form#neon-goal-split-form').trigger('submit')

    expect(useFinancialStateStore().state.goals.map((goal) => goal.monthlyAmount)).toEqual([
      250.5, 99.75,
    ])
  })

  it('en yenes, que no tienen decimales, lo que queda cuenta lo que se va a guardar', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.currency = 'JPY'
      draft.goals.push({ ...COCHE, id: 'moto', key: 'saving:moto', name: 'Moto' })
    })
    await nextTick()
    await button('Repartir el ahorro').trigger('click')
    await wrapper.get('input[name="splitTotal"]').setValue('101')
    for (const name of ['Coche', 'Moto'])
      await wrapper.get(`input[aria-label="Al mes para ${name}"]`).setValue('50,50')

    // Each one is saved as 51.
    expect(wrapper.get('[data-split-rest]').text()).toMatch(/^Repartes más de lo que ahorras\s*1\s/)
  })

  it('sumar 10 € conserva los céntimos', async () => {
    useFinancialStateStore().commitState((draft) => {
      draft.goals[0].monthlyAmount = 250.5
      draft.goals.push({ ...COCHE, id: 'moto', key: 'saving:moto', name: 'Moto' })
    })
    await nextTick()
    await button('Repartir el ahorro').trigger('click')
    await wrapper.get('button[aria-label="Sumar 10 € a Coche"]').trigger('click')

    const share = wrapper.get<HTMLInputElement>('input[aria-label="Al mes para Coche"]')
    expect(share.element.value).toBe('260,50')
  })
})
