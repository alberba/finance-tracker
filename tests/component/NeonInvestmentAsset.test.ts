import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, expect, it } from 'vitest'

import { buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import { assetDetail } from '../../src/neon/sections/investment/asset-view-model'
import NeonInvestmentAsset from '../../src/neon/sections/investment/NeonInvestmentAsset.vue'
import NeonInvestmentAssetMobile from '../../src/neon/sections/investment/NeonInvestmentAssetMobile.vue'
import type { State } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

beforeEach(() => setActivePinia(createPinia()))

/** An account whose only holding is 10 VWCE, bought at 100 €; without quotes unless given. */
function onlyVwce(quotes: State['quotes'] = {}) {
  const state = makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'fondos', name: 'Fondos', openingBalance: 0 },
    ],
    instruments: [
      {
        id: 'i-vwce',
        type: 'etf',
        symbol: 'VWCE',
        market: 'XETRA',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
    ],
    quotes,
    transactions: [
      {
        id: 't1',
        date: '2026-01-10',
        month: 1,
        type: 'investment',
        accountId: 'cash',
        destinationAccountId: 'fondos',
        categoryId: 'Fondos',
        description: 'Compra VWCE',
        amount: 1000,
        side: 'buy',
        units: 10,
        unitPrice: 100,
        symbol: 'VWCE',
        instrumentId: 'i-vwce',
      },
    ],
    contributions: [],
  })
  const today = buildInvestmentToday(state, {
    date: '2026-03-20',
    fxRates: { 'USD/EUR': { rate: 0.9368, date: '2026-03-20', stale: false } },
  })
  return assetDetail(state, buildInvestmentDashboardViewModel(state, 3, 'simple', today), 'fondos')!
}

const FRAMES = [
  ['escritorio', NeonInvestmentAsset],
  ['móvil', NeonInvestmentAssetMobile],
] as const

it.each(FRAMES)(
  'en %s, una posición sola no se lista y la ficha dice que su valor es estimado',
  (_, component) => {
    const wrapper = mount(component as typeof NeonInvestmentAssetMobile, {
      props: { detail: onlyVwce(), movements: false },
    })
    expect(wrapper.find('[data-asset-positions]').exists()).toBe(false)
    expect(wrapper.text()).toMatch(/Títulos\s*10/)
    expect(wrapper.text()).toContain('Valor estimado')
  },
)

it.each(FRAMES)(
  'en %s, una posición sola en dólares enseña en la ficha el importe original y el cambio',
  (_, component) => {
    const detail = onlyVwce({
      'i-vwce': {
        instrumentId: 'i-vwce',
        price: 200,
        currency: 'USD',
        timestamp: '2026-03-20T10:00:00.000Z',
        fetchedAt: '2026-03-20T10:00:00.000Z',
        dataType: 'live',
        source: 'test',
        status: 'fresh',
        isStale: false,
        previousClose: null,
        changePercent: null,
      },
    })
    const wrapper = mount(component as typeof NeonInvestmentAssetMobile, {
      props: { detail, movements: false },
    })
    expect(wrapper.get('[data-position-conversion]').text()).toMatch(
      /2\.000,00\sUS\$ · cambio 0,9368/,
    )
  },
)
