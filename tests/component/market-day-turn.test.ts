import { flushPromises, mount } from '@vue/test-utils'
import { setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import { useYearTurn } from '../../src/neon/app/use-year-turn'
import NeonInvestmentSection from '../../src/neon/sections/investment/NeonInvestmentSection.vue'
import NeonWealthSection from '../../src/neon/sections/wealth/NeonWealthSection.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { createTestPinia } from '../helpers/pinia'
import { makeState } from '../helpers/state'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 31, 22) })
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it.each([
  ['Inversión', NeonInvestmentSection, '1.500,00'],
  ['Patrimonio', NeonWealthSection, '5.500'],
])('%s conserva la cotización al volver a la app en otro mes', async (_, section, worth) => {
  const pinia = createTestPinia()
  setActivePinia(pinia)
  const at = '2026-10-31T20:00:00Z'
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      accounts: [
        { id: 'banco', kind: 'cash', name: 'Banco', openingBalance: 5000 },
        { id: 'broker', kind: 'investment', name: 'Broker', openingBalance: 0 },
      ],
      instruments: [
        {
          id: 'vwce',
          symbol: 'VWCE',
          market: 'XETR',
          type: 'etf',
          currency: 'EUR',
          provider: 'yahoo',
          active: true,
        },
      ],
      quotes: {
        vwce: {
          instrumentId: 'vwce',
          price: 150,
          previousClose: null,
          changePercent: null,
          currency: 'EUR',
          timestamp: at,
          fetchedAt: at,
          dataType: 'delayed',
          source: 'yahoo',
          status: 'fresh',
          isStale: false,
        },
      },
      transactions: [
        {
          id: 'compra',
          date: '2026-10-10',
          month: 10,
          type: 'investment',
          accountId: 'banco',
          destinationAccountId: 'broker',
          categoryId: null,
          description: 'Compra 10 VWCE',
          amount: 1000,
          side: 'buy',
          units: 10,
          unitPrice: 100,
          fee: 0,
          symbol: 'VWCE',
          instrumentId: 'vwce',
          movementCurrency: 'EUR',
        },
      ],
    }),
  )
  const app = defineComponent(() => {
    useYearTurn()
    return () => h(section, { isActive: true })
  })
  const wrapper = mount(app, { attachTo: document.body, global: { plugins: [pinia] } })
  await flushPromises()
  expect(wrapper.text()).toContain(worth)

  vi.setSystemTime(new Date(2026, 10, 1, 9))
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(wrapper.text()).toContain(worth)
  wrapper.unmount()
})
