import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { groupByYear } from '../../src/neon/sections/investment/movements'
import NeonInvestmentAssetYears from '../../src/neon/sections/investment/NeonInvestmentAssetYears.vue'
import type { State, Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
import { makeState } from '../helpers/state'

const buy = (id: string, date: string): Transaction => ({
  id,
  date,
  month: 3,
  type: 'investment',
  accountId: 'cash',
  destinationAccountId: 'fondos',
  categoryId: 'Fondos',
  description: 'Compra VWCE',
  amount: 100,
  side: 'buy',
  units: 1,
  unitPrice: 100,
  symbol: 'VWCE',
})

const transactions = [
  buy('now', '2026-03-10'),
  buy('old-1', '2025-03-10'),
  buy('old-2', '2025-02-10'),
]

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.unstubAllGlobals())

function mountYears(patch: Partial<State> = {}) {
  useFinancialStateStore().replaceState(makeState({ year: 2026, transactions, ...patch }))
  const wrapper = mount(NeonInvestmentAssetYears, {
    props: { years: groupByYear(transactions, 'EUR') },
  })
  return {
    wrapper,
    shown: () =>
      wrapper.findAll('[data-asset-movement]').map((row) => row.attributes('data-asset-movement')),
    olderYear: () => wrapper.get('button[aria-expanded]'),
    button: (text: string) => wrapper.findAll('button').find((item) => item.text() === text)!,
  }
}

it('abre el año más reciente y deja los anteriores plegados con lo que guardan', async () => {
  const { shown, olderYear } = mountYears()
  expect(shown()).toEqual(['now'])
  expect(olderYear().attributes('aria-expanded')).toBe('false')
  expect(olderYear().text()).toMatch(/2025.*2 operaciones.*Comprado 200,00\s€/)

  await olderYear().trigger('click')
  expect(olderYear().attributes('aria-expanded')).toBe('true')
  expect(shown()).toEqual(['now', 'old-1', 'old-2'])
})

it('un año que se pliega porque llega otro más reciente suelta sus filas', async () => {
  const older = transactions.slice(1)
  useFinancialStateStore().replaceState(makeState({ year: 2026, transactions }))
  const wrapper = mount(NeonInvestmentAssetYears, { props: { years: groupByYear(older, 'EUR') } })
  await wrapper.get('[data-asset-pick]').trigger('click')
  expect(wrapper.get('[data-bulk-count]').text()).toContain('1')

  await wrapper.setProps({ years: groupByYear(transactions, 'EUR') })
  expect(wrapper.find('[data-bulk-count]').exists()).toBe(false)
})

it('«Seleccionar todo» abre los años plegados, y plegar uno suelta sus filas', async () => {
  const { wrapper, shown, olderYear, button } = mountYears()
  await wrapper.get('[data-asset-pick]').trigger('click')
  await button('Seleccionar todo').trigger('click')
  expect(shown()).toEqual(['now', 'old-1', 'old-2'])
  expect(wrapper.get('[data-bulk-count]').text()).toContain('3')

  await olderYear().trigger('click')
  expect(shown()).toEqual(['now'])
  expect(wrapper.get('[data-bulk-count]').text()).toContain('1')
})

it('deshacer un borrado que no se puede guardar se ofrece otra vez', async () => {
  const queued = vi.spyOn(useSyncStore(), 'queueShown').mockResolvedValueOnce(true)
  const { wrapper, button } = mountYears()
  await wrapper.get('[data-asset-movement]').trigger('click')
  await button('Eliminar').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('Movimiento eliminado: Compra VWCE')

  queued.mockResolvedValueOnce(false)
  await button('Deshacer').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('No se pudo recuperar el movimiento')

  queued.mockResolvedValueOnce(true)
  await button('Deshacer').trigger('click')
  await flushPromises()
  expect(queued).toHaveBeenCalledTimes(3)
  expect(useFinancialStateStore().transactions.at(-1)).toMatchObject({ date: '2026-03-10' })
})

it('un borrado que termina con otro movimiento abierto no lo cierra', async () => {
  // Reduced motion: a panel that closes does it at once.
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }))
  let answer: (saved: boolean) => void = () => {}
  vi.spyOn(useSyncStore(), 'queueShown').mockReturnValueOnce(
    new Promise((resolve) => (answer = resolve)),
  )
  const { wrapper, button, olderYear } = mountYears()
  await olderYear().trigger('click')
  await wrapper.get('[data-asset-movement="now"]').trigger('click')
  await button('Eliminar').trigger('click')
  await wrapper.get('[data-asset-movement="old-1"]').trigger('click')

  answer(true)
  await flushPromises()

  expect(wrapper.get<HTMLDialogElement>('[data-movement-detail]').element.open).toBe(true)
  expect(wrapper.text()).toContain('Movimiento eliminado: Compra VWCE')
})

/** «Stock Events» connected, with the movements of the list among those it is sent. */
function mountConnected() {
  vi.stubGlobal('fetch', async () => Response.json({ configured: true }))
  const queued = vi.spyOn(useSyncStore(), 'queueShown').mockResolvedValue(true)
  const mapping = { symbol: 'VWCE', sync: true, watchlistId: 'lista', targetSymbol: '' }
  return {
    queued,
    ...mountYears({
      stockEvents: { enabled: true, apiKey: '', symbolMappings: [{ ...mapping, hidden: false }] },
    }),
  }
}

it('recuerda Stock Events al borrar una operación, y no si falla «Deshacer»', async () => {
  const { wrapper, button, queued } = mountConnected()
  await wrapper.get('[data-asset-movement]').trigger('click')
  await flushPromises()
  await button('Eliminar').trigger('click')
  await flushPromises()
  const notice = wrapper.get('[data-undo-toast]')
  expect(notice.text()).toContain(
    'Movimiento eliminado: Compra VWCE. Hazlo también en Stock Events.',
  )

  queued.mockResolvedValueOnce(false)
  await button('Deshacer').trigger('click')
  await flushPromises()
  expect(notice.text()).toContain('No se pudo recuperar el movimiento')
  expect(notice.text()).not.toContain('Stock Events')
})

it('recuerda Stock Events al borrar varias operaciones', async () => {
  const toast = document.createElement('div')
  toast.id = 'toast'
  document.body.append(toast)
  const { wrapper, button } = mountConnected()
  await wrapper.get('[data-asset-pick]').trigger('click')
  await button('Seleccionar todo').trigger('click')
  await flushPromises()
  await button('Eliminar').trigger('click')
  await button('Eliminar 3 movimientos').trigger('click')
  await flushPromises()
  expect(toast.textContent).toBe('Eliminadas 3 filas. Hazlo también en Stock Events.')
  toast.remove()
})
