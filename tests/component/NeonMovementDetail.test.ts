import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import NeonMovementDetail from '../../src/neon/sections/transactions/NeonMovementDetail.vue'
import { movementDetail } from '../../src/neon/sections/transactions/registry-view-model'
import type { Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'

vi.mock('../../src/lib/client/movement-commands', async () => {
  const { Effect } = await import('effect')
  const published = vi.fn(() => Effect.succeed(true))
  return {
    publishMovementCreate: published,
    publishMovementUpdate: published,
    publishMovementRemove: published,
    publishMovementsCreate: published,
    publishMovementsUpdate: published,
    publishMovementsRemove: published,
    buildMovementSavePublication: vi.fn(() => Effect.succeed(null)),
    buildMovementData: vi.fn(() => Effect.succeed(null)),
    movementFingerprint: vi.fn(),
  }
})

const payroll: Transaction = {
  id: 'tx-payroll',
  date: '2026-08-28',
  month: 8,
  type: 'income',
  accountId: 'corriente',
  categoryId: 'Nómina',
  description: 'Nómina de agosto',
  amount: 2000,
  createdAt: '2026-08-28T00:00:00.000Z',
}

let pinia: ReturnType<typeof createPinia>
const wrappers: { unmount(): void }[] = []

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    draft.accounts = [{ id: 'corriente', kind: 'cash', name: 'Corriente', openingBalance: 0 }]
    draft.categories = [
      { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
      { id: 'Comida', kind: 'expense', name: 'Comida', sortOrder: 0 },
    ]
    draft.transactions = [{ ...payroll }]
  })
})

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

type Wrapper = ReturnType<typeof mount<typeof NeonMovementDetail>>

const dateInput = (wrapper: Wrapper) =>
  wrapper
    .findAll('input')
    .find((input) => input.element.closest('label')?.textContent?.trim().startsWith('Fecha'))

const accountingMonthSelect = (wrapper: Wrapper) =>
  wrapper
    .findAll('select')
    .find((select) => select.element.closest('label')?.textContent?.includes('Cuenta en el mes'))

async function typeDate(wrapper: Wrapper, text: string) {
  const input = dateInput(wrapper)
  if (!input) throw new Error('Falta el campo Fecha')
  await input.setValue(text)
  await input.trigger('change')
}

async function openEditor() {
  const financialStore = useFinancialStateStore()
  const movement = financialStore.transactions[0]
  const wrapper = mount(NeonMovementDetail, {
    attachTo: document.body,
    global: { plugins: [pinia] },
    props: {
      open: true,
      movement,
      detail: movementDetail(movement, financialStore.transactions, {
        currency: 'EUR',
        categories: financialStore.state.categories,
        accountName: () => 'Corriente',
        plannedFor: () => 0,
      }),
    },
  })
  wrappers.push(wrapper)
  const edit = wrapper.findAll('button').find((button) => button.text() === 'Editar')
  if (!edit) throw new Error('Falta el botón Editar')
  await edit.trigger('click')
  return wrapper
}

describe('NeonMovementDetail: edición de fecha y mes contable (#573)', () => {
  it('guarda la fecha nueva y el mes contable elegido sin cambiar la fecha', async () => {
    const wrapper = await openEditor()

    await typeDate(wrapper, '28/08/2026')
    await accountingMonthSelect(wrapper)?.setValue('9')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-08-28',
      month: 9,
    })
  })

  it('al cambiar solo la fecha, el mes contable sigue a la fecha nueva', async () => {
    const wrapper = await openEditor()

    await typeDate(wrapper, '15/09/2026')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-09-15',
      month: 9,
    })
  })

  it('el mes elegido antes de escribir la fecha no se pierde al guardar (#573)', async () => {
    const wrapper = await openEditor()

    await accountingMonthSelect(wrapper)?.setValue('9')
    await typeDate(wrapper, '28/08/2026')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-08-28',
      month: 9,
    })
  })

  it('una sincronización que repite el mismo movimiento no cierra la edición', async () => {
    const wrapper = await openEditor()
    await typeDate(wrapper, '15/09/2026')

    await wrapper.setProps({ movement: { ...payroll } })
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({ date: '2026-09-15' })
  })

  it('una fecha inválida bloquea el guardado con su aviso', async () => {
    const wrapper = await openEditor()

    const input = dateInput(wrapper)
    if (!input) throw new Error('Falta el campo Fecha')
    await input.setValue('99/99/2026')
    await wrapper.get('form').trigger('submit')

    expect(useFinancialStateStore().transactions[0]).toMatchObject({
      date: '2026-08-28',
      month: 8,
    })
    expect(wrapper.get('[role="alert"]').text()).toContain('fecha válida')
  })
})
