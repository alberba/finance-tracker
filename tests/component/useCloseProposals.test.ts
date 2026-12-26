import { mount } from '@vue/test-utils'
import { Effect } from 'effect'
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Month } from '../../src/lib/month'
import { useCloseProposals } from '../../src/neon/sections/wealth/close-proposals'
import { fetchInstrumentCloses } from '../../src/services/market-api'
import { useFinancialStateStore } from '../../src/stores/financial-state'
import { makeState } from '../helpers/state'

vi.mock('../../src/services/market-api', () => ({
  fetchMarketQuotes: vi.fn(() => Effect.succeed({})),
  fetchExchangeRates: vi.fn(() => Effect.succeed({})),
  fetchInstrumentCloses: vi.fn(),
}))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-04-01T08:00:00Z'))
})
afterEach(() => vi.useRealTimers())

it('un cierre en duda se vuelve a pedir en la siguiente ronda sin bloquear mientras tanto', async () => {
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
      }),
    )
  })
  const march = { currency: 'EUR', splits: [] }
  vi.mocked(fetchInstrumentCloses).mockReturnValueOnce(
    Effect.succeed({ ...march, closes: [100, 100, 100, 110], lateCloses: [3] }),
  )
  let close!: ReturnType<typeof useCloseProposals>
  const wrapper = mount(
    defineComponent({
      setup() {
        close = useCloseProposals({ year: ref(2026), month: ref<Month>(3), closed: ref(false) })
        return () => null
      },
    }),
    { global: { plugins: [pinia] } },
  )
  await vi.advanceTimersByTimeAsync(0)
  expect(close.entries.value[0]).toMatchObject({ status: 'partial', value: 1100 })

  let answer!: () => void
  vi.mocked(fetchInstrumentCloses).mockReturnValue(
    Effect.promise(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ ...march, closes: [100, 100, 100, 120] })
        }),
    ),
  )
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(close.loading.value).toBe(false)
  answer()
  await vi.advanceTimersByTimeAsync(0)
  expect(close.entries.value[0]).toMatchObject({ status: 'priced', value: 1200 })

  // With nothing left in doubt it is not asked again.
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(fetchInstrumentCloses).toHaveBeenCalledTimes(2)
  wrapper.unmount()
})
