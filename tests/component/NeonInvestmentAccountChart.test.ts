import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'

import type { AccountChart } from '../../src/neon/sections/investment/asset-view-model'
import NeonInvestmentAccountChart from '../../src/neon/sections/investment/NeonInvestmentAccountChart.vue'
import { buildLineChart } from '../../src/neon/ui/line-chart'

const chart: AccountChart = {
  ...buildLineChart([1000, 900], [1000, 1200]),
  labels: ['ene', 'feb'],
  tickLabels: [],
  readings: [
    { name: 'ene 2026', value: '1.000,00 €' },
    { name: 'feb 2026', value: '900,00 €' },
  ],
  invested: ['1.000,00 €', '1.200,00 €'],
  label: 'Evolución de Crypto',
}

it('la leyenda da el valor y lo puesto del mes que se recorre, y en reposo no repite los de hoy', async () => {
  const wrapper = mount(NeonInvestmentAccountChart, { props: { chart } })
  const key = wrapper.get('[data-account-chart-key]')
  const plot = wrapper.get('[role="slider"]')
  expect(key.text()).not.toContain('€')

  await plot.trigger('keydown', { key: 'End' })
  expect(key.text()).toMatch(/Valor\s*900,00 €\s*Has puesto\s*1\.200,00 €/)

  await plot.trigger('keydown', { key: 'Escape' })
  expect(key.text()).not.toContain('€')
})
