import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'

import NeonAccountsBlock from '../../src/neon/sections/settings/NeonAccountsBlock.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { makeState } from '../helpers/state'

/** Una cuenta por año de saldo inicial, en la tabla de Configuración. */
function datesShown(years: number[]) {
  const pinia = createPinia()
  setActivePinia(pinia)
  const rows = years.map((_, i) => ({
    id: `c${i}`,
    name: `Cuenta ${i}`,
    openingBalance: 100,
    liquidity: '',
  }))
  const accounts = rows.map(({ id, name, openingBalance }, i) => ({
    kind: 'cash' as const,
    id,
    name,
    openingBalance,
    openingYear: years[i],
  }))
  useFinancialStateStore().replaceState(makeState({ accounts }))
  const wrapper = mount(NeonAccountsBlock, {
    props: { table: { rows, total: 300 } },
    global: { plugins: [pinia] },
  })
  return wrapper
    .get('[role="table"]')
    .text()
    .match(/a 1 de enero de \d+/g)
}

it('la cabecera lleva la fecha de casi todos los saldos y solo el que difiere dice la suya', () => {
  expect(datesShown([2026, 2026, 2026])).toEqual(['a 1 de enero de 2026'])
  expect(datesShown([2027, 2026, 2026])).toEqual(['a 1 de enero de 2026', 'a 1 de enero de 2027'])
})
