import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NeonAssetsBlock from '../../src/neon/sections/settings/NeonAssetsBlock.vue'
import { useFinancialStateStore } from '../../src/stores/financial-state'

const asset = (symbol: string) => ({
  id: symbol,
  name: symbol,
  openingBalance: 0,
  detail: '',
  warning: '',
  link: null,
  ticker: '',
  instrumentId: null,
  quoted: symbol,
  symbol,
  provider: '',
})

/** The pairs Yahoo has; searching a coin by its symbol only finds the one in dollars. */
const PAIRS = ['BTC-USD', 'BTC-EUR', 'BTC-GBP', 'KAS-USD']
let searched: string[]

beforeEach(() => {
  setActivePinia(createPinia())
  searched = []
  vi.stubGlobal('fetch', async (request: string) => {
    const url = new URL(request, 'https://app.test')
    if (url.pathname !== '/api/market/search') throw new Error(`Sin red: ${url.pathname}`)
    const query = url.searchParams.get('q')!
    searched.push(query)
    const symbols = PAIRS.filter((pair) => pair === query || pair === `${query}-USD`)
    return Response.json({
      results: symbols.map((symbol) => ({ symbol, type: 'CRYPTOCURRENCY' })),
    })
  })
})

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['USD', 'BTC', 'BTC-USD', ['BTC']],
  ['GBP', 'BTC', 'BTC-GBP', ['BTC', 'BTC-GBP']],
  ['CHF', 'BTC', 'BTC-EUR', ['BTC', 'BTC-CHF', 'BTC-EUR']],
  ['GBP', 'KAS', 'KAS-USD', ['KAS', 'KAS-GBP', 'KAS-EUR']],
])('con la moneda base %s, %s ofrece usar %s', async (currency, symbol, ticker, queries) => {
  useFinancialStateStore().commitState((draft) => {
    draft.currency = currency
  })
  const wrapper = mount(NeonAssetsBlock, {
    props: { table: { rows: [asset(symbol)], total: 0, alerts: 0 } },
  })

  await vi.waitFor(async () => {
    await flushPromises()
    expect(wrapper.get('[data-ticker-suggestion]').text()).toBe(`Usar ${ticker}`)
  })
  expect(searched).toEqual(queries)
  wrapper.unmount()
})
