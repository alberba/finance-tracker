import { mount } from '@vue/test-utils'
import { Effect } from 'effect'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NeonWealthMonths from '../../src/neon/sections/wealth/NeonWealthMonths.vue'
import NeonWealthMonthsMobile from '../../src/neon/sections/wealth/NeonWealthMonthsMobile.vue'
import { useNeonWealthScreens } from '../../src/neon/sections/wealth/wealth-screens'
import type { WealthSnapshot } from '../../src/scripts/types'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useWealthStore } from '../../src/stores/wealth'
import { makeState } from '../helpers/state'

const NOW = '2026-04-20T08:00:00.000Z'

vi.mock('../../src/services/market-api', () => ({
  fetchMarketQuotes: vi.fn(() => Effect.succeed({})),
  fetchExchangeRates: vi.fn(() => Effect.succeed({})),
  fetchInstrumentCloses: vi.fn(() =>
    Effect.succeed({ currency: 'EUR', splits: [], closes: [100, 100, 100, 130] }),
  ),
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(NOW))
})
afterEach(() => vi.useRealTimers())

/** 10 títulos comprados a 100 € que hoy, en abril, cotizan a 130 €. */
async function openHistory(wealthSnapshots: WealthSnapshot[]) {
  const pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().commitState((draft) => {
    Object.assign(
      draft,
      makeState({
        year: 2026,
        currency: 'EUR',
        accounts: [{ kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 0 }],
        instruments: [
          {
            id: 'aaa',
            type: 'stock',
            symbol: 'AAA',
            market: '',
            currency: 'EUR',
            provider: 'yahoo',
            active: true,
          },
        ],
        quotes: {
          aaa: {
            instrumentId: 'aaa',
            price: 130,
            currency: 'EUR',
            timestamp: NOW,
            fetchedAt: NOW,
            dataType: 'live',
            source: 'yahoo',
            status: 'fresh',
            isStale: false,
            previousClose: null,
            changePercent: null,
          },
        },
        transactions: [
          {
            id: 't1',
            date: '2026-01-12',
            month: 1,
            type: 'investment',
            accountId: 'bank',
            destinationAccountId: 'broker',
            categoryId: null,
            description: 'Compra',
            amount: 1000,
            side: 'buy',
            units: 10,
            unitPrice: 100,
            instrumentId: 'aaa',
          },
        ],
        wealthSnapshots,
      }),
    )
  })
  useWealthStore().setMonth(4)
  useNeonWealthScreens().go('months', 'history')
  const wrapper = mount(NeonWealthMonthsMobile, { global: { plugins: [pinia] } })
  await vi.advanceTimersByTimeAsync(0)
  const text = (selector: string) => wrapper.get(selector).text().replace(/\s/g, ' ')
  const table = mount(NeonWealthMonths, { global: { plugins: [pinia] } }).get('[role="table"]')
  return {
    // The net worth from January to April, on the desktop table.
    desktop: table.findAll('[role="row"]:last-child [role="cell"]').map((cell) => cell.text()),
    net: text('[data-wealth-net]'),
    april: wrapper.get('button[aria-label^="Abril"]').attributes('aria-label'),
    march: wrapper.get('button[aria-label^="Marzo"]').attributes('aria-label'),
  }
}

it('el mes en curso sin cerrar vale en el historial lo mismo que arriba, a mercado', async () => {
  const { net, april, march, desktop } = await openHistory([])
  expect(net).toBe('1.300,00 €')
  expect(april).toBe('Abril, sin cerrar: 1.300,00\u00a0€')
  expect(march).toBe('Marzo, sin cerrar: 1.000,00\u00a0€')
  expect(desktop).toEqual(['1.000', '1.000', '1.000', '1.300'])
})

it('el mes en curso ya cerrado enseña en el historial el saldo con el que se cerró', async () => {
  const { net, april } = await openHistory([
    { id: 'abril', year: 2026, month: 4, balances: { broker: 1250 } },
  ])
  expect(net).toBe('1.250,00 €')
  expect(april).toBe('Abril, cerrado: 1.250,00\u00a0€')
})

it('al cerrar, «Siguiente» va a la cuenta que falta y salta la ya escrita', async () => {
  // The mobile frame: no `min-width` query matches.
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  const pinia = createPinia()
  setActivePinia(pinia)
  const names = ['Banco', 'Hucha', 'Tarjeta']
  useFinancialStateStore().replaceState(
    makeState({
      year: 2026,
      accounts: names.map((name) => ({ kind: 'cash', id: name, name, openingBalance: 1000 })),
    }),
  )
  useWealthStore().setMonth(3)
  useNeonWealthScreens().go('months', 'close')
  const wrapper = mount(NeonWealthMonthsMobile, { global: { plugins: [pinia] } })
  const sheet = wrapper.get('dialog')
  const press = async (...keys: string[]) => {
    for (const key of keys) await sheet.get(`button[aria-label="${key}"]`).trigger('click')
  }
  const advance = async () => {
    await sheet.get('[data-figure-next]').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
  }

  await wrapper.get('[data-close-field="Hucha"]').trigger('click')
  await press('5', '0')
  await sheet.get('button[aria-label="Cerrar"]').trigger('click')
  await wrapper.get('[data-close-field="Banco"]').trigger('click')
  await press('9', '0', '0')
  await advance()
  expect(sheet.get('h2').text()).toBe('Tarjeta')
  await press('2', '0', 'Coma decimal', '5')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'En negativo')!
    .trigger('click')
  expect(sheet.get('[data-figure-next]').text()).toBe('Listo')
  await advance()

  expect(wrapper.get('[data-wealth-net]').text().replace(/\s/g, ' ')).toBe('929,50 €')
  vi.unstubAllGlobals()
})
