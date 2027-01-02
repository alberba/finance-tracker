import { makeState } from '../helpers/state'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'

import { useEntrySheet } from '../../src/composables/useEntrySheet'
import DashboardPendingCard from '../../src/neon/dashboard/DashboardPendingCard.vue'
import { usePendingPurchasesStore } from '../../src/neon/layout/pending-purchases'
import { useFinancialStateStore } from '../../src/stores/financial-state'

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

function setup() {
  const pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      currency: 'EUR',
      accounts: [{ kind: 'cash', id: 'acc-cash', name: 'Cuenta Principal', openingBalance: 1000 }],
      categories: [{ id: 'Vivienda', kind: 'expense', name: 'Vivienda', sortOrder: 0 }],
      pendingMovements: [
        pendingMovement('p1', 'Alquiler', 500),
        pendingMovement('p2', 'Internet', 40),
        pendingMovement('p3', 'Gimnasio', 39.9),
      ],
    }) as never,
  )
  const wrapper = mount(DashboardPendingCard, {
    attachTo: document.body,
    global: { plugins: [pinia] },
    props: {
      pending: {
        count: 3,
        note: '−579,90 € por confirmar',
        items: [
          {
            id: 'p1',
            description: 'Alquiler',
            amount: '−500,00 €',
            due: 'vence el 1 feb',
            tone: 'neutral',
          },
        ],
        moreLabel: 'Ver los 3 pendientes',
      },
    },
  })
  wrappers.push(wrapper)
  return wrapper
}

/** The first row of the card is now a purchase planned by its amount that a provider already brought. */
function bringPurchase(): void {
  const purchase = {
    ...pendingMovement('p1', 'Compra BTC', 50),
    type: 'investment' as const,
    side: 'buy' as const,
    instrumentId: 'btc',
  }
  useFinancialStateStore().commitState((draft) => {
    draft.pendingMovements = [purchase, pendingMovement('p2', 'Internet', 40)]
    draft.transactions = [
      {
        id: 'brought',
        type: 'investment',
        accountId: 'acc-cash',
        categoryId: null,
        description: 'Compra BTC',
        date: '2026-02-01',
        month: 2,
        amount: 50,
        instrumentId: 'btc',
        side: 'buy',
        units: 0.5,
        unitPrice: 100,
        provenance: {
          provider: 'broker-x',
          reason: 'Importación',
          compatibility: 'compatible',
          recurring: false,
        },
      },
    ]
  })
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount())
})

describe('DashboardPendingCard', () => {
  it('pulsar la fila abre el pendiente en la hoja de alta para editarlo', async () => {
    const wrapper = setup()

    await wrapper.get('[aria-label^="Editar Alquiler antes de confirmar"]').trigger('click')

    expect(useEntrySheet().pending.value?.id).toBe('p1')
    useEntrySheet().closeEntrySheet()
  })

  it('«Ver los N pendientes» abre el panel con todos, no lleva a Movimientos', async () => {
    const wrapper = setup()
    const more = wrapper.findAll('a, button').find((node) => node.text() === 'Ver los 3 pendientes')
    if (!more) throw new Error('Falta «Ver los 3 pendientes»')

    await more.trigger('click')
    await nextTick()

    const panel = wrapper
      .findAll('dialog')
      .find(
        (dialog) =>
          (dialog.element as HTMLDialogElement).open && dialog.get('h2').text() === 'Por confirmar',
      )
    if (!panel) throw new Error('No se abrió el panel «Por confirmar»')
    expect(panel.findAll('[data-pending-item]').map((item) => item.text())).toEqual([
      expect.stringContaining('Alquiler'),
      expect.stringContaining('Internet'),
      expect.stringContaining('Gimnasio'),
    ])
  })

  it('«Confirmar todo» deja fuera una compra ya importada aunque tenga sus títulos', async () => {
    const wrapper = setup()
    bringPurchase()
    await nextTick()
    await wrapper.get('input').setValue('0,5')

    expect(wrapper.findAll('button').map((button) => button.text())).toContain('Confirmar 1')
  })

  it('una compra ya importada se confirma sin títulos, y si es otra los pide sin volver a preguntar', async () => {
    const wrapper = setup()
    bringPurchase()
    await nextTick()
    const purchases = usePendingPurchasesStore()
    const confirm = () => wrapper.get('[aria-label="Confirmar Alquiler"]')

    await confirm().trigger('click')
    expect(purchases.question?.imported.map(({ id }) => id)).toEqual(['brought'])
    purchases.question?.answer('apart')
    await flushPromises()

    const units = wrapper.get<HTMLInputElement>('input')
    expect(document.activeElement).toBe(units.element)
    expect(confirm().attributes('disabled')).toBeDefined()

    await units.setValue('0,5')
    await confirm().trigger('click')
    await flushPromises()
    expect(purchases.question).toBeNull()
    expect(wrapper.text()).toContain('Confirmado')
  })
})
