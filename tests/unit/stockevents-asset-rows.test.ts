import { expect, it } from 'vitest'

import { stockEventsAssetRows } from '../../src/domain/stockevents/asset-rows'
import type { Instrument, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

const instrument = (id: string, patch: Partial<Instrument> = {}): Instrument => ({
  id,
  symbol: id.toUpperCase(),
  type: 'etf',
  market: 'XETRA',
  currency: 'EUR',
  active: true,
  ...patch,
})

const trade = (
  instrumentId: string,
  destinationAccountId: string,
  side: 'buy' | 'sell' = 'buy',
): Transaction => ({
  id: `${side}-${instrumentId}-${destinationAccountId}`,
  date: side === 'buy' ? '2026-01-10' : '2026-02-10',
  month: side === 'buy' ? 1 : 2,
  type: 'investment',
  accountId: 'banco',
  categoryId: null,
  description: '',
  amount: 10,
  declared: false,
  side,
  units: 1,
  unitPrice: 10,
  instrumentId,
  destinationAccountId,
})

const rows = (
  instruments: Instrument[],
  transactions: Transaction[],
  sent: Record<string, string> = {},
) =>
  stockEventsAssetRows(
    makeState({
      instruments,
      transactions,
      accounts: [
        { id: 'oro', kind: 'investment', name: 'Oro', openingBalance: 0 },
        { id: 'broker', kind: 'investment', name: 'Bróker', openingBalance: 0 },
      ],
    }),
    (id) => ({ watchlistId: sent[id] ?? null, ticker: id }),
    '2026-03-01',
  )

it('ordena primero los que se envían y después por nombre', () => {
  const assets = ['zeta', 'beta', 'alfa', 'gama'].map((id) => instrument(id))

  expect(rows(assets, [], { zeta: 'l', gama: 'l' }).map(({ id }) => id)).toEqual([
    'gama',
    'zeta',
    'alfa',
    'beta',
  ])
})

it('un activo se llama como la cuenta que solo lo tiene a él; si no, por su símbolo', () => {
  const assets = [instrument('ppfb'), instrument('aged'), instrument('btc', { type: 'crypto' })]
  const trades = [trade('ppfb', 'oro'), trade('aged', 'broker'), trade('btc', 'broker')]

  expect(rows(assets, trades)).toMatchObject([
    { name: 'AGED', meta: 'ETF · XETRA' },
    { name: 'BTC', meta: 'Cripto' },
    { name: 'Oro', meta: 'PPFB' },
  ])
})

it('dos activos con el mismo símbolo se distinguen por su mercado', () => {
  const assets = [
    instrument('a', { symbol: 'PPFB' }),
    instrument('b', { symbol: 'PPFB', market: 'Milán' }),
  ]

  expect(rows(assets, [trade('a', 'oro')])).toMatchObject([
    { name: 'Oro', meta: 'PPFB · XETRA' },
    { name: 'PPFB', meta: 'ETF · Milán' },
  ])
})

it('da por vendido solo el que ya no tiene títulos en ninguna cuenta', () => {
  const assets = ['vendido', 'traspasado', 'nuevo'].map((id) => instrument(id))
  const trades = [
    trade('vendido', 'oro'),
    trade('vendido', 'oro', 'sell'),
    trade('traspasado', 'oro'),
    trade('traspasado', 'oro', 'sell'),
    trade('traspasado', 'broker'),
  ]

  expect(
    rows(assets, trades)
      .filter(({ sold }) => sold)
      .map(({ id }) => id),
  ).toEqual(['vendido'])
})
