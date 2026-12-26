import { mount } from '@vue/test-utils'
import { Effect } from 'effect'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import NeonWealthMonths from '../../src/neon/sections/wealth/NeonWealthMonths.vue'
import type { WealthSnapshot } from '../../src/scripts/types'
import { fetchInstrumentCloses } from '../../src/services/market-api'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { useWealthStore } from '../../src/stores/wealth'
import { makeState } from '../helpers/state'

vi.mock('../../src/services/market-api', () => ({
  fetchMarketQuotes: vi.fn(() => Effect.succeed({})),
  fetchExchangeRates: vi.fn(() => Effect.succeed({})),
  fetchInstrumentCloses: vi.fn(),
}))

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** Enero de 2027 en pantalla, sin ningún cierre: 1.000 € y 10 títulos comprados en 2026. */
async function openJanuary(now: string, wealthSnapshots: WealthSnapshot[] = []) {
  vi.setSystemTime(new Date(now))
  vi.mocked(fetchInstrumentCloses).mockImplementation((_, year) =>
    Effect.succeed({
      currency: 'EUR',
      splits: [],
      closes: year === 2026 ? [...Array<number>(12).fill(20), 30] : [30, 40],
    }),
  )
  const pinia = createPinia()
  setActivePinia(pinia)
  useFinancialStateStore().replaceState(
    makeState({
      year: 2027,
      currency: 'EUR',
      accounts: [
        { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 },
        { kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 0 },
      ],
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
      transactions: [
        {
          id: 'buy',
          date: '2026-06-12',
          month: 6,
          type: 'investment',
          accountId: 'bank',
          destinationAccountId: 'broker',
          categoryId: null,
          description: 'Compra',
          amount: 200,
          side: 'buy',
          units: 10,
          unitPrice: 20,
          instrumentId: 'aaa',
        },
      ],
      wealthSnapshots,
    }),
  )
  useWealthStore().setMonth(1)
  const wrapper = mount(NeonWealthMonths, { global: { plugins: [pinia] } })
  await vi.advanceTimersByTimeAsync(0)
  return wrapper
}

it('en enero, diciembre se propone con los saldos y los precios de fin de su año', async () => {
  const wrapper = await openJanuary('2027-01-02T10:00:00Z')

  await wrapper.get('button[aria-label="Mes anterior"]').trigger('click')
  await vi.advanceTimersByTimeAsync(0)

  const field = (name: string) =>
    wrapper.get<HTMLInputElement>(`input[aria-label="Saldo de ${name} en diciembre 2026"]`).element
  expect(field('Banco').placeholder).toBe('800,00')
  expect(field('Bróker').value).toBe('300,00')
})

it('cerrar diciembre en enero lo guarda en su año y no cierra enero', async () => {
  const wrapper = await openJanuary('2027-01-02T10:00:00Z')

  await wrapper.get('button[aria-label="Mes anterior"]').trigger('click')
  await vi.advanceTimersByTimeAsync(0)
  const close = wrapper.findAll('button').find((b) => b.text() === 'Cerrar diciembre 2026')
  await close!.trigger('click')

  expect(useFinancialStateStore().state.wealthSnapshots).toMatchObject([
    { year: 2026, month: 12, balances: { bank: 800, broker: 300 } },
  ])
})

it('en febrero, enero se sigue comparando con el diciembre cerrado', async () => {
  const wrapper = await openJanuary('2027-02-10T10:00:00Z', [
    { id: 'dic', year: 2026, month: 12, balances: { bank: 750, broker: 300 } },
  ])

  const cash = wrapper.get('[data-ledger-group="cash"]').text()
  expect(wrapper.text()).toContain('Dic 2026')
  expect(cash).toMatch(/Banco\s*750,00/)
})

it('un mes de un año futuro enseña sus saldos sin ofrecer cerrarlo', async () => {
  const wrapper = await openJanuary('2026-12-26T10:00:00Z')

  expect(wrapper.findAll('button').filter((b) => b.text().startsWith('Cerrar'))).toEqual([])
  expect(wrapper.get('[data-close-status]').text()).toBe('Podrás cerrarlo cuando llegue')
  const bank = wrapper.get<HTMLInputElement>('input[aria-label="Saldo de Banco en enero"]').element
  expect(bank.placeholder).toBe('800,00')
  expect(bank.disabled).toBe(true)
  expect(wrapper.findAll('[role="table"] button[aria-label*="sin cerrar"]')).toHaveLength(12)
})

it.each([
  ['un año de trabajo futuro, sin terminar diciembre', '2026-12-26T10:00:00Z'],
  ['un año de trabajo futuro, en enero', '2026-01-15T10:00:00Z'],
  ['febrero', '2027-02-10T10:00:00Z'],
])('no ofrece el diciembre anterior con %s', async (_, now) => {
  const wrapper = await openJanuary(now)

  const previous = wrapper.get('button[aria-label="Mes anterior"]')
  expect(previous.attributes('aria-disabled')).toBe('true')
  expect(wrapper.find('button[aria-label^="Diciembre 2026"]').exists()).toBe(false)
})
