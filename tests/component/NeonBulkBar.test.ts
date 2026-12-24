import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import NeonBulkBar from '../../src/neon/sections/transactions/NeonBulkBar.vue'
import type { Transaction } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useSyncStore } from '../../src/stores/sync'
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

  it.each([
    [false, 'income'],
    [true, ''],
  ])('al aplicar un cambio (guardado: %s) deja elegido «%s»', async (saved, left) => {
    const queued = vi.spyOn(useSyncStore(), 'queueShown').mockResolvedValue(saved)
    wrapper = mountBar(['manual'])
    const type = wrapper.get<HTMLSelectElement>('select[aria-label="Cambiar tipo"]')
    await type.setValue('income')

    const apply = buttonByText(wrapper, 'Aplicar')
    await Promise.all([apply.trigger('click'), apply.trigger('click')])
    await flushPromises()

    expect(type.element.value).toBe(left)
    expect(queued).toHaveBeenCalledOnce()
  })

  it('no deja cambiar ni eliminar una selección en la que todo es importado, y dice por qué', async () => {
    wrapper = mountBar(['importado-1', 'importado-2'])
    await wrapper.get('select[aria-label="Cambiar tipo"]').setValue('income')

    expect(buttonByText(wrapper, 'Aplicar').attributes('disabled')).toBeDefined()
    expect(buttonByText(wrapper, 'Eliminar').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('Los importados no se editan en lote.')
  })
})
