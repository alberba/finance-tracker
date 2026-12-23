import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { ExchangeRates } from '../../src/domain/investment/exchange-rates'
import { buildPositionEvolution } from '../../src/domain/investment/position-evolution'
import { buildInvestmentToday } from '../../src/domain/investment/positions'
import { buildInvestmentDashboardViewModel } from '../../src/domain/investment/view-model'
import type { Month } from '../../src/lib/month'
import { assetDetail } from '../../src/neon/sections/investment/asset-view-model'
import NeonInvestmentAssetPositions from '../../src/neon/sections/investment/NeonInvestmentAssetPositions.vue'
import { makeState } from '../helpers/state'
import type { Instrument, Transaction } from '../../src/scripts/types'

function buy(
  id: string,
  month: Month,
  instrumentId: string,
  symbol: string,
  units: number,
  price: number,
): Transaction {
  return {
    id,
    date: `2026-0${month}-10`,
    month,
    type: 'investment',
    accountId: 'cash',
    destinationAccountId: 'crypto',
    categoryId: 'Crypto',
    description: `Compra ${symbol}`,
    amount: units * price,
    side: 'buy',
    units,
    unitPrice: price,
    symbol,
    instrumentId,
  }
}

const DATE = '2026-03-10'

function cryptoDetail(
  withEvolution = false,
  { quoteCurrency = 'EUR', fxRates = {} }: { quoteCurrency?: string; fxRates?: ExchangeRates } = {},
) {
  const instrument = (id: string, symbol: string): Instrument => ({
    id,
    type: 'crypto',
    symbol,
    market: 'cripto',
    currency: 'EUR',
    provider: 'yahoo',
    active: true,
  })
  const state = makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'cash', name: 'Cuenta', openingBalance: 0 },
      { kind: 'investment', id: 'crypto', name: 'Crypto', openingBalance: 0 },
    ],
    instruments: [instrument('i-btc', 'BTC'), instrument('i-eth', 'ETH')],
    // Only BTC has a quote: ETH is an estimate.
    quotes: {
      'i-btc': {
        instrumentId: 'i-btc',
        price: 5000,
        currency: quoteCurrency,
        timestamp: '2026-03-10T10:00:00.000Z',
        fetchedAt: '2026-03-10T10:00:00.000Z',
        dataType: 'live',
        source: 'test',
        status: 'fresh',
        isStale: false,
        previousClose: null,
        changePercent: null,
      },
    },
    transactions: [buy('t1', 1, 'i-btc', 'BTC', 2, 2000), buy('t2', 2, 'i-eth', 'ETH', 10, 100)],
    wealthSnapshots: [{ id: 'snap-2026-03', year: 2026, month: 3, balances: { crypto: 12000 } }],
    contributions: [],
  })
  const vm = buildInvestmentDashboardViewModel(
    state,
    3,
    'simple',
    buildInvestmentToday(state, { date: '2026-03-20', fxRates }),
  )
  // BTC has monthly closes; ETH has none and takes its share of the account.
  const evolution = withEvolution
    ? buildPositionEvolution(state, 'crypto', 3, {
        'i-btc': { closes: [1800, 1900, 2500, 5000], currency: 'EUR' },
      })
    : undefined
  return assetDetail(state, vm, 'crypto', { evolution })!
}

describe('NeonInvestmentAssetPositions', () => {
  it('lista BTC y ETH de la cuenta con sus cifras y marca solo la que no tiene cotización', () => {
    const { positions, unpricedNote } = cryptoDetail()
    const wrapper = mount(NeonInvestmentAssetPositions, {
      props: { positions, note: unpricedNote },
    })

    const btc = wrapper.get('[data-asset-position-line="BTC"]').text()
    const eth = wrapper.get('[data-asset-position-line="ETH"]').text()
    expect(btc).toContain('10.000,00')
    expect(btc).toContain('2.000\u00a0€')
    expect(btc).not.toContain('Sin cotización')
    expect(eth).toContain('Sin cotización')
    // A quinta parte de los 12.000 € del cierre, lo que costó de la cuenta: no lo que deja BTC.
    expect(eth).toContain('2.400,00')
  })

  it.each<{ name: string; fxRates: ExchangeRates; value: string; conversion: string }>([
    {
      name: 'el tipo de hoy',
      fxRates: { 'USD/EUR': { rate: 0.9368, date: DATE, stale: false } },
      value: '9.368,00',
      conversion: 'cambio 0,9368 del 10 mar 2026',
    },
    {
      name: 'un tipo atrasado',
      fxRates: { 'USD/EUR': { rate: 0.9368, date: DATE, stale: true } },
      value: '9.368,00',
      conversion: 'cambio atrasado: 0,9368 del 10 mar 2026',
    },
    {
      // Los 12.000 € de la cuenta, a partes de lo invertido: 4.000 de 5.000.
      name: 'ningún tipo',
      fxRates: {},
      value: '9.600,00',
      conversion: 'sin tipo de cambio, valor estimado',
    },
  ])(
    'con $name, la posición en dólares enseña su valor en euros, el original y el cambio',
    ({ fxRates, value, conversion }) => {
      const { positions, unpricedNote } = cryptoDetail(false, { quoteCurrency: 'USD', fxRates })
      const wrapper = mount(NeonInvestmentAssetPositions, {
        props: { positions, note: unpricedNote },
      })

      const btc = wrapper.get('[data-asset-position-line="BTC"]')
      expect(btc.text()).toContain(value)
      expect(btc.text()).not.toContain('Sin cotización')
      expect(btc.get('[data-position-conversion]').text()).toMatch(/^10\.000,00\sUS\$/)
      expect(btc.get('[data-position-conversion]').text()).toContain(conversion)
      expect(wrapper.findAll('[data-position-conversion]')).toHaveLength(1)
    },
  )

  it('en móvil apila cada posición con las mismas cifras', () => {
    const { positions, unpricedNote } = cryptoDetail()
    const wrapper = mount(NeonInvestmentAssetPositions, {
      props: { positions, note: unpricedNote, stacked: true },
    })

    expect(
      wrapper
        .findAll('[data-asset-position-line]')
        .map((row) => row.attributes('data-asset-position-line')),
    ).toEqual(['BTC', 'ETH'])
    expect(wrapper.get('[data-asset-position-line="BTC"]').text()).toContain(
      '2 · media 2.000\u00a0€',
    )
  })

  it('dibuja la evolución de cada posición y avisa de que la que no tiene histórico es aproximada', () => {
    const { positions, unpricedNote } = cryptoDetail(true)
    const wrapper = mount(NeonInvestmentAssetPositions, {
      props: { positions, note: unpricedNote },
    })

    const btc = wrapper.get('[data-position-evolution="BTC"]')
    const eth = wrapper.get('[data-position-evolution="ETH"]')
    expect(btc.attributes('role')).toBe('img')
    expect(btc.attributes('aria-label')).toBe(
      'Evolución de BTC: de 3.800,00\u00a0€ en ene a 10.000,00\u00a0€ en mar',
    )
    expect(eth.attributes('aria-label')).toContain('Evolución aproximada de ETH')
  })

  it('sin evolución calculada no dibuja ninguna', () => {
    const { positions, unpricedNote } = cryptoDetail()
    const wrapper = mount(NeonInvestmentAssetPositions, {
      props: { positions, note: unpricedNote },
    })

    expect(wrapper.find('[data-position-evolution]').exists()).toBe(false)
  })

  it.each([false, true])(
    'cada posición lleva al detalle de su instrumento (apilada: %s)',
    async (stacked) => {
      const { positions, unpricedNote } = cryptoDetail()
      const wrapper = mount(NeonInvestmentAssetPositions, {
        props: { positions, note: unpricedNote, stacked },
      })

      const link = wrapper.get('[data-asset-position-line="ETH"] a')
      expect(link.attributes('href')).toBe('/inversion?instrumento=i-eth')
      await link.trigger('click')
      expect(wrapper.emitted('open')).toEqual([['i-eth']])
    },
  )

  it.each([false, true])(
    'añade «Sin instrumento» con su valor y lo invertido, sin enlace (apilada: %s)',
    (stacked) => {
      const { positions, unpricedNote } = cryptoDetail()
      const uninstrumented = {
        value: '180,00\u00a0€',
        invested: '200,00\u00a0€',
        gain: '−20,00\u00a0€',
        ret: '−10,0\u00a0%',
        tone: 'loss' as const,
      }
      const wrapper = mount(NeonInvestmentAssetPositions, {
        props: { positions, note: unpricedNote, uninstrumented, stacked },
      })

      const row = wrapper.get('[data-asset-uninstrumented]')
      expect(row.text()).toContain('Sin instrumento')
      expect(row.text()).toContain('180,00')
      expect(row.text()).toContain('200,00')
      expect(row.find('a').exists()).toBe(false)
    },
  )

  it('sin capital sin instrumento no añade la fila', () => {
    const { positions, unpricedNote } = cryptoDetail()
    const wrapper = mount(NeonInvestmentAssetPositions, {
      props: { positions, note: unpricedNote, uninstrumented: null },
    })

    expect(wrapper.find('[data-asset-uninstrumented]').exists()).toBe(false)
  })
})
