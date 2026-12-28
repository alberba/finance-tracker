import { describe, expect, it } from 'vitest'

import { splitNotice } from '../../src/neon/sections/investment/split-notice'
import type { Instrument, Transaction } from '../../src/scripts/types'

const trade = (date: string, side: 'buy' | 'sell' = 'buy', accountId = 'broker'): Transaction => ({
  id: `${accountId}-${date}-${side}`,
  date,
  month: 9,
  type: 'investment',
  accountId: 'bank',
  destinationAccountId: accountId,
  categoryId: null,
  description: side,
  amount: 2000,
  side,
  units: 10,
  unitPrice: 200,
  instrumentId: 'aapl',
})

const AAPL: Instrument = {
  id: 'aapl',
  type: 'stock',
  symbol: 'AAPL',
  market: 'NASDAQ',
  currency: 'USD',
  provider: 'yahoo',
  active: true,
}

function noticeOf(
  splitRatios: Record<string, string>,
  {
    transactions = [trade('2026-09-10')],
    instrument = {},
    accounts = ['broker'],
  }: { transactions?: Transaction[]; instrument?: Partial<Instrument>; accounts?: string[] } = {},
) {
  return splitNotice(
    {
      accounts: [
        { kind: 'investment', id: 'nueva', name: 'Nueva', openingBalance: 0 },
        { kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 0 },
      ],
      transactions,
      instruments: [{ ...AAPL, ...instrument }],
    },
    accounts.map((accountId) => ({ accountId, instrumentId: 'aapl', symbol: 'AAPL' })),
    { aapl: { closes: [], currency: 'USD', splits: Object.keys(splitRatios), splitRatios } },
    '2026-12-27',
  )
}

const NOVEMBER = { '2026-11-16': '10:1' }

describe('aviso de split en el detalle', () => {
  it.each([
    ['un split', NOVEMBER, 'Tuvo un split 10:1 el 16 nov. Revisa tus títulos.'],
    [
      'un contrasplit',
      { '2026-11-16': '1:10' },
      'Tuvo un contrasplit 1:10 el 16 nov. Revisa tus títulos.',
    ],
    [
      'varios',
      { '2026-10-01': '2:1', '2026-11-16': '3:2' },
      'Tuvo 2 splits, el último 3:2 el 16 nov. Revisa tus títulos.',
    ],
  ])('dice %s posterior a la compra', (_, splits, text) => {
    expect(noticeOf(splits)?.text).toBe(text)
  })

  it.each([
    ['anterior a la compra', { transactions: [trade('2026-11-17')] }],
    ['del mismo día de la compra', { transactions: [trade('2026-11-16')] }],
    [
      'de cuando no quedaba ninguno, aunque se volviera a comprar',
      { transactions: [trade('2026-09-10'), trade('2026-10-01', 'sell'), trade('2026-12-01')] },
    ],
    ['ya revisado', { instrument: { reviewedSplit: '2026-11-16' } }],
    ['de algo sin fuente de precio', { instrument: { provider: undefined } }],
  ])('calla uno %s', (_, held) => {
    expect(noticeOf(NOVEMBER, held)).toBeNull()
  })

  it('la cuenta que lo compró después calla, aunque otra ya lo tuviera', () => {
    const transactions = [trade('2026-12-01', 'buy', 'nueva'), trade('2026-09-10')]
    expect(noticeOf(NOVEMBER, { transactions, accounts: ['nueva'] })).toBeNull()
    expect(noticeOf(NOVEMBER, { transactions, accounts: ['nueva', 'broker'] })).toMatchObject({
      instrumentId: 'aapl',
      day: '2026-11-16',
    })
  })

  it('una cuenta avisa de lo que «Revisado» da por bueno en las demás', () => {
    const transactions = [trade('2026-10-20', 'buy', 'nueva'), trade('2026-09-10')]
    const splits = { '2026-10-01': '2:1', '2026-11-16': '10:1' }
    expect(noticeOf(splits, { transactions, accounts: ['nueva'] })).toMatchObject({
      day: '2026-11-16',
      text: 'Tuvo 2 splits, el último 10:1 el 16 nov. Revisa tus títulos en Nueva y Bróker.',
      changes: [
        '1 oct: cada título de antes son 2 ahora.',
        '16 nov: cada título de antes son 10 ahora.',
      ],
    })
  })
})
