import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { expect, it } from 'vitest'

import NeonAccountsBlock from '../../src/neon/sections/settings/NeonAccountsBlock.vue'
import NeonAssetsBlock from '../../src/neon/sections/settings/NeonAssetsBlock.vue'
import NeonLiabilitiesBlock from '../../src/neon/sections/settings/NeonLiabilitiesBlock.vue'

const row = { id: 'uno', name: 'Uno', openingBalance: 290.75 }
const account = { ...row, liquidity: '' }
const asset = {
  ...row,
  detail: '',
  warning: '',
  link: null,
  ticker: '',
  instrumentId: null,
  quoted: 'Uno',
  symbol: '',
  provider: '',
}
const liability = { ...row, kind: 'liability' as const }

it.each([
  {
    block: 'Cuentas',
    label: 'Saldo inicial',
    render: () => mount(NeonAccountsBlock, { props: { table: { rows: [account], total: 0 } } }),
  },
  {
    block: 'Activos',
    label: 'Valor inicial',
    render: () =>
      mount(NeonAssetsBlock, { props: { table: { rows: [asset], total: 0, alerts: 0 } } }),
  },
  {
    block: 'Pasivos',
    label: 'Importe inicial',
    render: () =>
      mount(NeonLiabilitiesBlock, { props: { table: { rows: [liability], total: 0 } } }),
  },
])('$block: «abc» como importe se queda escrito con su aviso', async ({ label, render }) => {
  setActivePinia(createPinia())
  const wrapper = render()
  const input = wrapper.get<HTMLInputElement>(`[aria-label="${label} de Uno"]`)

  await input.setValue('abc')
  await input.trigger('change')

  const error = wrapper.get('[role="alert"]')
  expect(error.text()).toBe(`El ${label.toLowerCase()} no es un número.`)
  expect(input.attributes('aria-describedby')).toBe(error.attributes('id'))
  expect(input.element.value).toBe('abc')
  wrapper.unmount()
})
