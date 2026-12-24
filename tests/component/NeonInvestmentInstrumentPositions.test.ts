import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import { buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import type { Month } from '../../src/lib/month'
import { instrumentDetail } from '../../src/neon/sections/investment/instrument-view-model'
import NeonInvestmentInstrumentPositions from '../../src/neon/sections/investment/NeonInvestmentInstrumentPositions.vue'
import { makeState } from '../helpers/state'
import type { Transaction } from '../../src/scripts/types'

function buy(
  id: string,
  month: Month,
  units: number,
  price: number,
  extra: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    date: `2026-0${month}-10`,
    month,
    type: 'investment',
    accountId: 'cash',
    destinationAccountId: 'crypto',
    categoryId: 'Crypto',
    description: 'Compra ETH',
    amount: units * price,
    side: 'buy',
    units,
    unitPrice: price,
    symbol: 'ETH',
    ...extra,
  }
}

/** ETH in Crypto (10 at 100 €) and in Bitvavo (4 at 120 €); no quote for it. */
function ethDetail() {
  const state = makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'crypto', name: 'Crypto', openingBalance: 0 },
      { kind: 'investment', id: 'bitvavo', name: 'Bitvavo', openingBalance: 0 },
    ],
    categories: [
      { id: 'Crypto', kind: 'investment', name: 'Crypto', sortOrder: 0 },
      { id: 'Bitvavo', kind: 'investment', name: 'Bitvavo', sortOrder: 1 },
    ],
    instruments: [
      {
        id: 'i-eth',
        type: 'crypto',
        symbol: 'ETH',
        market: 'cripto',
        currency: 'EUR',
        provider: 'yahoo',
        active: true,
      },
    ],
    quotes: {},
    transactions: [
      buy('t1', 1, 10, 100, { instrumentId: 'i-eth' }),
      buy('t2', 2, 4, 120, {
        categoryId: 'Bitvavo',
        instrumentId: 'i-eth',
        destinationAccountId: 'bitvavo',
      }),
    ],
    wealthSnapshots: [
      { id: 'snap-2026-03', year: 2026, month: 3, balances: { crypto: 1200, bitvavo: 600 } },
    ],
    contributions: [],
  })
  const vm = buildInvestmentDashboardViewModel(
    state,
    3,
    'simple',
    buildInvestmentToday(state, { date: '2026-03-20' }),
  )
  return instrumentDetail(state, vm, 'i-eth')!
}

describe('NeonInvestmentInstrumentPositions', () => {
  it('lista una línea por cuenta y el total debajo', () => {
    const { positions, total, unpricedNote } = ethDetail()
    const wrapper = mount(NeonInvestmentInstrumentPositions, {
      props: { positions, total, note: unpricedNote },
    })

    expect(
      wrapper
        .findAll('[data-instrument-position]')
        .map((row) => row.attributes('data-instrument-position')),
    ).toEqual(['crypto', 'bitvavo'])
    expect(wrapper.get('[data-instrument-position="crypto"]').text()).toContain('1.200,00')
    expect(wrapper.get('[data-instrument-position="bitvavo"]').text()).toContain('600,00')
    expect(wrapper.get('[data-instrument-total]').text()).toContain('14')
    expect(wrapper.get('[data-instrument-total]').text()).toContain('1.800,00')
  })

  it('en móvil apila cada cuenta con sus cifras y su total', () => {
    const { positions, total, unpricedNote } = ethDetail()
    const wrapper = mount(NeonInvestmentInstrumentPositions, {
      props: { positions, total, note: unpricedNote, stacked: true },
    })

    expect(wrapper.get('[data-instrument-position="crypto"]').text()).toContain('10 títulos')
    expect(wrapper.get('[data-instrument-total]').text()).toContain('1.800,00')
  })

  it.each([false, true])(
    'con una sola cuenta no repite sus cifras en un total (apilada: %s)',
    (stacked) => {
      const { positions, total, unpricedNote } = ethDetail()
      const wrapper = mount(NeonInvestmentInstrumentPositions, {
        props: { positions: positions.slice(0, 1), total, note: unpricedNote, stacked },
      })

      expect(wrapper.findAll('[data-instrument-position]')).toHaveLength(1)
      expect(wrapper.find('[data-instrument-total]').exists()).toBe(false)
    },
  )

  it('sin cotización marca cada cuenta como estimada', () => {
    const { positions, total, unpricedNote } = ethDetail()
    const wrapper = mount(NeonInvestmentInstrumentPositions, {
      props: { positions, total, note: unpricedNote },
    })

    expect(wrapper.get('[data-instrument-position="crypto"]').text()).toContain('Sin cotización')
  })

  it('sin posiciones lo dice en vez de dejar una tabla vacía', () => {
    const wrapper = mount(NeonInvestmentInstrumentPositions, {
      props: { positions: [], total: null, note: null },
    })

    expect(wrapper.find('[data-instrument-no-positions]').exists()).toBe(true)
    expect(wrapper.find('[data-instrument-total]').exists()).toBe(false)
  })
})
