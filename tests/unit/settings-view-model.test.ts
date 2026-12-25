import { describe, expect, it } from 'vitest'

import { buildAssetsViewModel } from '../../src/domain/settings/view-model'
import type { Instrument, State, Transaction } from '../../src/scripts/types'

function instrument(partial: Partial<Instrument> & Pick<Instrument, 'id' | 'symbol'>): Instrument {
  return {
    type: 'etf',
    market: '',
    currency: 'EUR',
    provider: 'yahoo',
    active: true,
    ...partial,
  }
}

function buy(partial: Partial<Transaction>): Transaction {
  return {
    id: `tx-${Math.random()}`,
    type: 'investment',
    date: '2026-07-01',
    amount: 100,
    categoryId: 'Fondo',
    description: '',
    accountId: 'bank',
    ...partial,
  } as Transaction
}

/** The slice of the state the settings views read. */
function state(overrides: Partial<State> = {}): State {
  return {
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 1000 },
      { kind: 'cash', id: 'broker', name: 'Bróker · efectivo', openingBalance: 50 },
      { kind: 'investment', id: 'fund', name: 'Fondo', openingBalance: 2000 },
      { kind: 'investment', id: 'gold', name: 'Oro', openingBalance: 300 },
    ],
    categories: [
      { id: 'Fondo', kind: 'investment', name: 'Fondo', sortOrder: 0 },
      { id: 'Oro', kind: 'investment', name: 'Oro', sortOrder: 1 },
      { id: 'Otra', kind: 'investment', name: 'Otra', sortOrder: 2 },
    ],
    instruments: [],
    transactions: [],
    twrLiquidityAccountIds: ['broker'],
    stockEvents: {
      enabled: true,
      apiKey: '',
      symbolMappings: [],
      cashMappings: [{ accountId: 'broker', watchlistId: 'wl-cash' }],
    },
    ...overrides,
  } as unknown as State
}

describe('buildAssetsViewModel', () => {
  it('lists every asset with its instruments and their linked and pending movements', () => {
    const vm = buildAssetsViewModel(
      state({
        instruments: [instrument({ id: 'vwce', symbol: 'VWCE' })],
        transactions: [
          buy({ symbol: 'VWCE', instrumentId: 'vwce', destinationAccountId: 'fund' }),
          buy({ symbol: 'VWCE', instrumentId: 'vwce', destinationAccountId: 'fund' }),
          buy({ symbol: 'VWCE', destinationAccountId: 'fund' }),
        ],
      }),
    )

    const fund = vm.assets.find((asset) => asset.id === 'fund')!
    expect(fund.instruments).toEqual([
      expect.objectContaining({ id: 'vwce', symbol: 'VWCE', linked: 2, pending: 1 }),
    ])
    expect(fund).toMatchObject({ pending: 1, symbols: ['VWCE'] })
    expect(vm.assets.find((asset) => asset.id === 'gold')).toMatchObject({
      instruments: [],
      pending: 0,
      symbols: [],
    })
  })

  it('does not list an archived asset but still lets it own its symbols', () => {
    const vm = buildAssetsViewModel(
      state({
        accounts: [
          { id: 'bank', kind: 'cash', name: 'Banco', openingBalance: 1000 },
          { id: 'broker', kind: 'cash', name: 'Bróker · efectivo', openingBalance: 50 },
          { id: 'fund', kind: 'investment', name: 'Fondo', openingBalance: 0 },
          { id: 'old', kind: 'investment', name: 'Viejo', openingBalance: 0, archived: true },
        ],
        instruments: [instrument({ id: 'vwce', symbol: 'VWCE' })],
        transactions: [buy({ symbol: 'VWCE', instrumentId: 'vwce', destinationAccountId: 'old' })],
      }),
    )

    expect(vm.assets.map((asset) => asset.id)).toEqual(['fund'])
    expect(vm.orphanSymbols).toEqual([])
  })
})

describe('buildAssetsViewModel · activos que ya no existen', () => {
  it('leaves apart the symbols of an instrument whose asset is gone', () => {
    const vm = buildAssetsViewModel(
      state({
        instruments: [instrument({ id: 'old', symbol: 'OLD' })],
        transactions: [buy({ symbol: 'OLD', instrumentId: 'old', categoryId: 'Borrado' })],
      }),
    )

    expect(vm.orphanSymbols).toEqual(['OLD'])
  })
})
