import { describe, expect, it } from 'vitest'

import {
  monthEndPrices,
  todaysPrices,
  type InstrumentCloses,
} from '../../src/domain/investment/month-end-prices'
import { buildCloseProposals } from '../../src/domain/investment/positions'
import type { Month } from '../../src/lib/month'
import type { Instrument, Quote, State, Transaction } from '../../src/scripts/types'
import { makeState } from '../helpers/state'

// Lo que el cierre de noviembre propone el 5 de diciembre de 2026 (#697).

const instrument = (id: string, provider: string | undefined = 'yahoo'): Instrument => ({
  id,
  type: 'etf',
  symbol: id.toUpperCase(),
  market: 'XETRA',
  currency: 'EUR',
  ...(provider ? { provider } : {}),
  active: true,
})

const buy = (
  id: string,
  date: string,
  instrumentId: string | undefined,
  units: number,
  unitPrice: number,
  destinationAccountId = 'broker',
): Transaction => ({
  id,
  date,
  month: Number(date.slice(5, 7)) as Month,
  type: 'investment',
  accountId: 'bank',
  destinationAccountId,
  categoryId: null,
  description: id,
  amount: units * unitPrice,
  ...(instrumentId ? { side: 'buy' as const, units, unitPrice, instrumentId } : {}),
})

const portfolio = (transactions: Transaction[], overrides: Partial<State> = {}): State =>
  makeState({
    year: 2026,
    currency: 'EUR',
    accounts: [
      { kind: 'cash', id: 'bank', name: 'Banco', openingBalance: 9000 },
      { kind: 'investment', id: 'broker', name: 'Bróker', openingBalance: 0 },
    ],
    instruments: [instrument('vwce'), { ...instrument('plan'), provider: undefined }],
    transactions,
    ...overrides,
  })

/** Cierres de diciembre de 2025 a diciembre de 2026; noviembre es la posición 11. */
const series = (
  november: number | null,
  december: number,
  extra: Partial<InstrumentCloses> = {},
) => ({
  closes: [...Array.from({ length: 11 }, () => 1), november, december],
  currency: 'EUR',
  ...extra,
})

const november = (state: State, closes: Record<string, InstrumentCloses>) =>
  buildCloseProposals(state, 11, { unitPrices: monthEndPrices(closes, 11, 'EUR') })[0]

describe('proposal for a month already over', () => {
  it('takes the units held and the price at the end of that month, not today’s', () => {
    const state = portfolio([
      buy('t1', '2026-10-05', 'vwce', 10, 100),
      buy('t2', '2026-12-02', 'vwce', 5, 125),
    ])

    expect(november(state, { vwce: series(120, 130) })).toMatchObject({
      status: 'priced',
      value: 1200,
    })
  })

  it('converts a price in dollars at the rate of that month end', () => {
    const state = portfolio([buy('t1', '2026-10-05', 'vwce', 10, 100)])
    const rates = [...Array.from({ length: 11 }, () => 1), 0.9, 0.8]

    expect(november(state, { vwce: series(120, 130, { currency: 'USD', rates }) })).toMatchObject({
      status: 'priced',
      value: 1080,
    })
  })

  it.each([
    ['price', series(null, 130)],
    ['rate', series(120, 130, { currency: 'USD', rates: [] })],
    [
      'rate of that day, only an older one',
      series(120, 130, {
        currency: 'USD',
        rates: Array.from({ length: 13 }, () => 0.9),
        lateRates: [11],
      }),
    ],
  ])('proposes nothing without the %s', (_, closes) => {
    const state = portfolio([buy('t1', '2026-10-05', 'vwce', 10, 100)])

    expect(november(state, { vwce: closes })).toMatchObject({ status: 'unpriced', value: null })
  })

  it('estimates an account quoted in part from the close before that month', () => {
    // October closed at 2.000 €: half of it is the plan, by cost. November is saved too, and does not count.
    const state = portfolio(
      [
        buy('t1', '2026-09-05', 'vwce', 10, 100),
        buy('t2', '2026-09-06', 'plan', 10, 100),
        buy('t3', '2026-11-06', 'plan', 1, 50),
      ],
      {
        wealthSnapshots: [
          { id: 'oct', year: 2026, month: 10, balances: { broker: 2000 } },
          { id: 'nov', year: 2026, month: 11, balances: { broker: 9999 } },
        ],
      },
    )

    expect(november(state, { vwce: series(120, 130) })).toMatchObject({
      status: 'partial',
      value: 1200 + 1000 + 50,
    })
  })

  it('money with no instrument leaves the account to be checked', () => {
    const state = portfolio([
      buy('t1', '2026-10-05', 'vwce', 10, 100),
      buy('t2', '2026-10-06', undefined, 1, 300),
    ])

    expect(november(state, { vwce: series(120, 130) })).toMatchObject({
      status: 'partial',
      value: 1500,
    })
  })

  it('an account that sold everything at a gain is worth 0, not minus the gain', () => {
    const sale = {
      ...buy('t2', '2026-11-05', 'vwce', 10, 130),
      side: 'sell' as const,
      amount: -1300,
    }
    const state = portfolio([buy('t1', '2026-10-05', 'vwce', 10, 100), sale])

    expect(november(state, {})).toMatchObject({ status: 'empty', value: 0 })
  })
})

describe('proposal for the month in progress', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  const quote = (patch: Partial<Quote> = {}): Quote => ({
    instrumentId: 'vwce',
    price: 130,
    currency: 'EUR',
    timestamp: '2026-12-04T16:35:00Z',
    fetchedAt: '2026-12-05T11:58:00Z',
    dataType: 'unknown',
    source: 'yahoo',
    status: 'stale',
    isStale: true,
    previousClose: null,
    changePercent: null,
    ...patch,
  })
  const prices = (patch: Partial<Quote>, stale = false) =>
    todaysPrices(portfolio([], { quotes: { vwce: quote(patch) } }), {
      now,
      fxRates: { 'USD/EUR': { rate: 0.9, date: '2026-12-04', stale } },
    })

  it('uses the last quote on a weekend, at today’s rate', () => {
    expect(prices({})).toEqual({ vwce: 130 })
    expect(prices({ currency: 'USD' })).toEqual({ vwce: 117 })
  })

  it.each([
    ['its source has not confirmed today', { fetchedAt: '2026-12-01T10:00:00Z' }, false],
    ['stopped trading weeks ago', { timestamp: '2026-11-10T10:00:00Z' }, false],
    ['needs a rate that is late', { currency: 'USD' }, true],
  ])('leaves out a quote that %s', (_, patch, stale) => {
    expect(prices(patch, stale)).toEqual({})
  })
})
