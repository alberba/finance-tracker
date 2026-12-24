import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import NeonBulkBar from '../../src/neon/sections/transactions/NeonBulkBar.vue'
import type { Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useUiStore } from '../../src/stores/ui'
import { buttonByText } from '../helpers/buttons'
import { makeState } from '../helpers/state'

const manual: Transaction = {
  id: 'manual',
  date: '2026-09-10',
  month: 9,
  type: 'expense',
  accountId: 'corriente',
  categoryId: null,
  description: 'Cena',
  amount: 30,
}
const provenance = { provider: 'bitvavo' } as Transaction['provenance']
const imported = ['importado-1', 'importado-2'].map((id) => ({ ...manual, id, provenance }))

let pinia: ReturnType<typeof createPinia>
let wrapper: ReturnType<typeof mountBar> | undefined

function mountBar(selected: string[]) {
  useUiStore().ui.txSelectedIds = selected
  return mount(NeonBulkBar, { global: { plugins: [pinia] }, props: { allShownSelected: false } })
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({ year: 2026, transactions: [manual, ...imported] }),
  )
})

afterEach(() => wrapper?.unmount())

describe('NeonBulkBar', () => {
  it('pregunta solo por lo que va a eliminar y dice cuántos importados se conservan', async () => {
    wrapper = mountBar(['manual', 'importado-1', 'importado-2'])
    await buttonByText(wrapper, 'Eliminar').trigger('click')

    const text = wrapper.get('[role="alertdialog"]').text().replace(/\s+/g, ' ')
    expect(text).toContain('¿Eliminar 1 movimiento? No se puede deshacer.')
    expect(text).toContain('2 importados se conservan.')
    expect(buttonByText(wrapper, 'Eliminar 1 movimiento').exists()).toBe(true)
  })

  it('avisa si lo que se elimina deja una venta sin títulos', async () => {
    const trade = (id: string, date: string, side: 'buy' | 'sell'): Transaction => ({
      ...manual,
      id,
      date,
      type: 'investment',
      destinationAccountId: 'fondos',
      instrumentId: 'vwce',
      side,
      units: 4,
    })
    useFinancialStateStore().commitState((draft) => {
      draft.instruments = [
        { id: 'vwce', type: 'etf', symbol: 'VWCE', market: '', currency: 'EUR', active: true },
      ]
      draft.transactions = [trade('buy', '2020-01-10', 'buy'), trade('sell', '2020-03-12', 'sell')]
    })
    wrapper = mountBar(['buy'])
    await buttonByText(wrapper, 'Eliminar').trigger('click')

    expect(wrapper.get('[role="alertdialog"]').text()).toContain(
      'Faltarían 4 títulos de VWCE el 12 de marzo de 2020.',
    )
  })

  it('no deja cambiar ni eliminar una selección en la que todo es importado, y dice por qué', async () => {
    wrapper = mountBar(['importado-1', 'importado-2'])
    await wrapper.get('select[aria-label="Cambiar tipo"]').setValue('income')

    expect(buttonByText(wrapper, 'Aplicar').attributes('disabled')).toBeDefined()
    expect(buttonByText(wrapper, 'Eliminar').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Los importados no se editan en lote.')
  })
})
