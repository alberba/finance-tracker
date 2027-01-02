import { makeState } from '../helpers/state'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import NeonPendingMenu from '../../src/neon/layout/NeonPendingMenu.vue'
import type { Instrument, Quote } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useRecurringStore } from '../../src/stores/recurring'

const wrappers: Array<ReturnType<typeof mount>> = []

function pendingMovement(id: string, description: string, amount: number) {
  return {
    id,
    occurrenceKey: `rule-${id}:2026-02-01`,
    ruleId: `rule-${id}`,
    occurrenceDate: '2026-02-01',
    type: 'expense' as const,
    accountId: 'acc-cash',
    categoryId: 'Vivienda',
    description,
    amount,
    status: 'pending' as const,
    createdAt: '2026-02-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    transactionId: null,
  }
}

function setup(pending: Array<ReturnType<typeof pendingMovement>>) {
  setActivePinia(createPinia())
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      currency: 'EUR',
      accounts: [{ kind: 'cash', id: 'acc-cash', name: 'Cuenta Principal', openingBalance: 1000 }],
      categories: [
        { id: 'Nómina', kind: 'income', name: 'Nómina', sortOrder: 0 },
        { id: 'Vivienda', kind: 'expense', name: 'Vivienda', sortOrder: 0 },
      ],
      transactions: [],
      wealthSnapshots: [],
      budgetCells: [],
      goals: [],
      contributions: [],
      recurringRules: [],
      pendingMovements: pending,
      instruments: [],
      quotes: {},
    }) as never,
  )
  const wrapper = mount(NeonPendingMenu, { attachTo: document.body })
  wrappers.push(wrapper)
  return { wrapper, recurringStore: useRecurringStore() }
}

const trigger = (wrapper: ReturnType<typeof mount>) =>
  wrapper.get('button[aria-label^="Por confirmar"]')

async function openMenu(wrapper: ReturnType<typeof mount>) {
  await trigger(wrapper).trigger('click')
  await nextTick()
}

/** The open bottom sheet whose title is `title` (the list is «Por confirmar»; a detail, its description). */
function openSheet(wrapper: ReturnType<typeof mount>, title = 'Por confirmar') {
  const sheet = wrapper
    .findAll('dialog')
    .find(
      (dialog) => (dialog.element as HTMLDialogElement).open && dialog.get('h2').text() === title,
    )
  if (!sheet) throw new Error(`No open sheet titled ${title}`)
  return sheet
}

/** Opens the review of the pending `description` from its row in the list. */
async function review(wrapper: ReturnType<typeof mount>, description: string) {
  await openSheet(wrapper).get(`button[aria-label^="Revisar ${description}"]`).trigger('click')
  await flushPromises()
  return openSheet(wrapper, description)
}

beforeEach(() => {
  document.body.innerHTML = ''
  // Without motion: no «Confirmado» pause.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('reduce'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
})

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
  vi.unstubAllGlobals()
})

describe('NeonPendingMenu', () => {
  it('al confirmar uno vuelve a la lista con los que quedan', async () => {
    const { wrapper, recurringStore } = setup([
      pendingMovement('p1', 'Alquiler', 500),
      pendingMovement('p2', 'Internet', 40),
    ])
    await openMenu(wrapper)

    const sheet = await review(wrapper, 'Alquiler')
    await sheet.get('[data-pending-confirm]').trigger('click')
    await flushPromises()

    expect(recurringStore.openPendingMovements.map((item) => item.description)).toEqual([
      'Internet',
    ])
    expect(openSheet(wrapper).findAll('[data-pending-item]')).toHaveLength(1)
  })

  it('«Confirmar los N» los apunta todos, dice cuánto suman y cierra la hoja', async () => {
    const { wrapper, recurringStore } = setup([
      pendingMovement('p1', 'Alquiler', 500),
      pendingMovement('p2', 'Internet', 40),
    ])
    await openMenu(wrapper)
    const confirmAll = openSheet(wrapper).get('button[data-pending-confirm-all]')
    expect(confirmAll.text().replace(/\s/g, ' ')).toBe('Confirmar los 2 · −540,00 €')

    await confirmAll.trigger('click')
    await flushPromises()

    expect(recurringStore.openPendingMovements).toHaveLength(0)
    expect(useFinancialStateStore().transactions).toHaveLength(2)
    expect(
      wrapper.findAll('dialog').some(({ element }) => (element as HTMLDialogElement).open),
    ).toBe(false)
  })

  it('uno recién confirmado no reaparece mientras el servidor contesta', async () => {
    const { wrapper } = setup([
      pendingMovement('p1', 'Alquiler', 500),
      pendingMovement('p2', 'Internet', 40),
    ])
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'Alquiler')
    await sheet.get('[data-pending-confirm]').trigger('click')
    await flushPromises()

    // What the sync renders between the movement's answer and the pending's.
    useFinancialStateStore().commitState((draft) => {
      draft.pendingMovements.find(({ id }) => id === 'p1')!.status = 'pending'
    })
    await flushPromises()

    const list = openSheet(wrapper)
    expect(list.findAll('[data-pending-item]')).toHaveLength(1)
    expect(list.get('[data-pending-confirm-all]').text()).toContain('Confirmar 1 ')
  })

  it('saltar desde el detalle descarta el vencimiento sin apuntar nada', async () => {
    const { wrapper, recurringStore } = setup([pendingMovement('p1', 'Alquiler', 500)])
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'Alquiler')
    await sheet.get('button[data-pending-skip]').trigger('click')
    await flushPromises()

    expect(recurringStore.openPendingMovements).toHaveLength(0)
    expect(useFinancialStateStore().transactions).toHaveLength(0)
  })
})

describe('NeonPendingMenu: compras recurrentes', () => {
  /** A plan of 55 € of AGED due on `date`; the market says 9.41 €. */
  function setupPurchase(date = '2026-02-02', others: never[] = []) {
    const purchase = {
      ...pendingMovement('p1', 'AGED mensual', 55),
      occurrenceDate: date,
      type: 'investment' as const,
      destinationAccountId: 'acc-etf',
      instrumentId: 'aged',
      side: 'buy' as const,
      fee: 0,
    }
    const app = setup([purchase as never, ...others, pendingMovement('p2', 'Internet', 40)])
    useFinancialStateStore().commitState((draft) => {
      draft.accounts.push({ id: 'acc-etf', kind: 'investment', name: 'ETF', openingBalance: 0 })
      draft.instruments = [
        { id: 'aged', symbol: 'AGED', type: 'etf', currency: 'EUR', provider: 'yahoo' },
      ] as Instrument[]
      draft.quotes = { aged: { instrumentId: 'aged', price: 9.41, currency: 'EUR' } as Quote }
    })
    return app
  }
  const confirmOne = '[data-pending-confirm]'
  const units = 'input[aria-label="Títulos de AGED mensual"]'
  const purchased = () =>
    useFinancialStateStore().transactions.filter(({ type }) => type === 'investment')

  it('se confirma escribiendo solo los títulos, con el precio que sale del importe', async () => {
    const { wrapper } = setupPurchase()
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'AGED mensual')
    expect(sheet.get<HTMLButtonElement>(confirmOne).element.disabled).toBe(true)

    await sheet.get(units).setValue('5,863539')
    expect(sheet.text().replace(/\s/g, ' ')).toContain('a 9,38 €')
    await sheet.get(confirmOne).trigger('click')
    await flushPromises()

    expect(purchased()).toMatchObject([
      { date: '2026-02-02', amount: 55, units: 5.863539, unitPrice: 9.38, fee: 0 },
    ])
  })

  it('el teclado escribe una sola coma, un cero delante si falta, y borra', async () => {
    const { wrapper } = setupPurchase()
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'AGED mensual')
    for (const key of ['Coma decimal', '5', 'Coma decimal', '8', '6', 'Borrar'])
      await sheet.get(`button[aria-label="${key}"]`).trigger('click')

    expect(sheet.get<HTMLInputElement>(units).element.value).toBe('0,58')
  })

  it('los títulos escritos siguen en la lista al volver sin confirmar', async () => {
    const { wrapper } = setupPurchase()
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'AGED mensual')
    await sheet.get(units).setValue('5,863539')
    await sheet.get('button[aria-label="Volver a la lista"]').trigger('click')
    await flushPromises()

    const list = openSheet(wrapper)
    expect(list.get('[data-pending-item="p1"]').text()).toContain('5,863539')
    expect(list.get('[data-pending-confirm-all]').text()).toContain('Confirmar los 2')
  })

  it('tras confirmar una compra pide los títulos de la siguiente', async () => {
    const other = {
      ...pendingMovement('p3', 'IQQI mensual', 55),
      type: 'investment',
      destinationAccountId: 'acc-etf',
      instrumentId: 'aged',
      side: 'buy',
      fee: 0,
    } as never
    const { wrapper } = setupPurchase('2026-02-02', [other])
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'AGED mensual')
    await sheet.get(units).setValue('5,863539')
    await sheet.get(confirmOne).trigger('click')
    await flushPromises()

    const next = openSheet(wrapper, 'IQQI mensual')
    expect(next.get<HTMLInputElement>('input').element.value).toBe('')
  })

  it('«Confirmar» de abajo deja esperando la compra sin títulos', async () => {
    const { wrapper, recurringStore } = setupPurchase()
    await openMenu(wrapper)
    const confirmAll = openSheet(wrapper).get('[data-pending-confirm-all]')
    expect(confirmAll.text().replace(/\s/g, ' ')).toBe('Confirmar 1 · −40,00 €')
    await confirmAll.trigger('click')
    await flushPromises()

    expect(recurringStore.openPendingMovements.map(({ id }) => id)).toEqual(['p1'])
  })

  it('unos títulos que no cuadran con el mercado avisan y no entran en «Confirmar los N»', async () => {
    const { wrapper, recurringStore } = setupPurchase()
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'AGED mensual')
    await sheet.get(units).setValue('58,63539')
    expect(sheet.text()).toContain('Revisa los títulos')

    await sheet.get('button[aria-label="Volver a la lista"]').trigger('click')
    await flushPromises()
    await openSheet(wrapper).get('[data-pending-confirm-all]').trigger('click')
    await flushPromises()
    expect(recurringStore.openPendingMovements.map(({ id }) => id)).toEqual(['p1'])
  })

  it('deslizar a la derecha una compra sin títulos abre su revisión en vez de confirmarla', async () => {
    const { wrapper, recurringStore } = setupPurchase()
    await openMenu(wrapper)
    const row = openSheet(wrapper).get('[data-pending-item="p1"] button')
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(300)
    const at = (clientX: number) => ({ clientX, clientY: 10, pointerId: 1, isPrimary: true })
    await row.trigger('pointerdown', at(20))
    await row.trigger('pointermove', at(220))
    await row.trigger('pointerup', at(220))
    await flushPromises()

    expect(openSheet(wrapper, 'AGED mensual').find(units).exists()).toBe(true)
    expect(recurringStore.openPendingMovements).toHaveLength(2)
  })

  it('si cae en sábado se apunta el lunes', async () => {
    const { wrapper } = setupPurchase('2026-01-31')
    await openMenu(wrapper)
    const sheet = await review(wrapper, 'AGED mensual')
    await sheet.get(units).setValue('5,863539')
    await sheet.get(confirmOne).trigger('click')
    await flushPromises()

    expect(purchased()).toMatchObject([{ date: '2026-02-02', month: 2 }])
  })
})
