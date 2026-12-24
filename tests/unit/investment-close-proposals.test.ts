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

const sell = (
  id: string,
  date: string,
  instrumentId: string,
  units: number,
  unitPrice: number,
): Transaction => ({
  ...buy(id, date, instrumentId, units, unitPrice),
  side: 'sell',
  amount: -units * unitPrice,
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

const november = (
  state: State,
  closes: Record<string, InstrumentCloses>,
  splits?: Record<string, string[] | null>,
) => buildCloseProposals(state, 11, { unitPrices: monthEndPrices(closes, 11, 'EUR'), splits })[0]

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
  ])('proposes nothing without the %s', (_, closes) => {
    const state = portfolio([buy('t1', '2026-10-05', 'vwce', 10, 100)])

    expect(november(state, { vwce: closes })).toMatchObject({ status: 'unpriced', value: null })
  })

  it.each([
    ['price', { lateCloses: [11] }],
    ['rate', { rates: Array.from({ length: 13 }, () => 1), currency: 'USD', lateRates: [11] }],
  ])('a %s that may not be of that day leaves the account to be checked', (_, late) => {
    const state = portfolio([buy('t1', '2026-10-05', 'vwce', 10, 100)])

    expect(november(state, { vwce: series(120, 130, late) })).toMatchObject({
      status: 'partial',
      value: 1200,
    })
  })

  it.each([
    ['after a purchase of another year', ['2025-06-10'], 'partial'],
    ['before the first purchase', ['2024-06-10'], 'priced'],
    ['that could not be read', null, 'partial'],
  ])('a split %s: %j leaves the account «%s»', (_, days, status) => {
    const state = portfolio([
      buy('t1', '2025-03-05', 'vwce', 10, 100),
      buy('t2', '2026-10-05', 'vwce', 5, 100),
    ])

    expect(november(state, { vwce: series(120, 130) }, { vwce: days })).toMatchObject({ status })
  })

  it('a split while it held nothing does not count for what it bought later', () => {
    const state = portfolio([
      buy('t1', '2025-03-05', 'vwce', 10, 100),
      sell('t2', '2025-05-05', 'vwce', 10, 110),
      buy('t3', '2026-10-05', 'vwce', 5, 100),
    ])

    expect(november(state, { vwce: series(120, 130) }, { vwce: ['2025-06-10'] })).toMatchObject({
      status: 'priced',
      value: 600,
    })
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
    const state = portfolio([
      buy('t1', '2026-10-05', 'plan', 10, 100),
      sell('t2', '2026-11-05', 'plan', 10, 130),
    ])

    expect(november(state, {})).toMatchObject({ status: 'empty', value: 0 })
  })

  it.each([
    [120, 'partial', [{ kind: 'untitled-balance' }]],
    [490, 'partial', [{ kind: 'untitled-balance' }]],
    [520, 'empty', []],
  ])('sold everything at %d after a close of 5.000 €: 0 is «%s»', (price, status, reasons) => {
    const state = portfolio(
      [buy('t1', '2026-09-05', 'plan', 10, 100), sell('t2', '2026-11-05', 'plan', 10, price)],
      { wealthSnapshots: [{ id: 'oct', year: 2026, month: 10, balances: { broker: 5000 } }] },
    )

    expect(november(state, {})).toMatchObject({ status, value: 0, reasons })
  })
})

describe('what keeps an account from closing at market (#703)', () => {
  const unitless = (id: string, date: string): Transaction => ({
    ...buy(id, date, 'vwce', 0, 0),
    amount: 100,
  })
  const opening: Transaction = {
    ...buy('o1', '2026-11-20', 'vwce', 4, 100),
    side: 'opening',
    amount: 0,
  }
  const etf = (transactions: Transaction[], manualClose = false) =>
    portfolio(transactions, {
      accounts: [
        {
          kind: 'investment',
          id: 'broker',
          name: 'ETF mundial',
          openingBalance: 400,
          ...(manualClose ? { manualClose } : {}),
        },
      ],
    })
  const purchases = [unitless('t1', '2026-01-08'), unitless('t2', '2026-02-09')]
  const later = buy('t3', '2026-03-09', 'vwce', 3, 100)
  const closes = { vwce: series(120, 130) }

  it('titles from before and purchases without titles are solved each on its own', () => {
    const units = { kind: 'missing-units', movementIds: ['t1', 't2'], onlyPurchases: true }

    expect(november(etf([...purchases, later]), closes).reasons).toEqual([
      { kind: 'missing-opening', before: { year: 2026, month: 1 }, instrumentId: 'vwce' },
      units,
    ])
    expect(november(etf([...purchases, later, opening]), closes).reasons).toEqual([units])
    const complete = purchases.map((tx) => ({ ...tx, units: 1, unitPrice: 100 }))
    expect(november(etf([...complete, later, opening]), closes)).toMatchObject({
      status: 'priced',
      reasons: [],
    })
  })

  it('an account kept by hand gives no reason and keeps its state and its value', () => {
    const told = november(etf([...purchases, later]), closes)

    expect(november(etf([...purchases, later], true), closes)).toEqual({ ...told, reasons: [] })
  })

  it.each([
    ['no source', 'plan', {}, undefined, 'no-price-source'],
    ['a split', 'vwce', closes, ['2026-11-02'], 'split'],
    ['splits that could not be read', 'vwce', closes, null, 'unconfirmed-price'],
    [
      'a late price',
      'vwce',
      { vwce: series(120, 130, { lateCloses: [11] }) },
      [],
      'unconfirmed-price',
    ],
  ])('%s is told as what it is, not as missing titles', (_, id, prices, splits, kind) => {
    const state = portfolio([buy('t1', '2026-10-05', id, 10, 100)])

    const { reasons } = november(state, prices, splits === undefined ? undefined : { [id]: splits })
    expect(reasons.map((reason) => reason.kind)).toEqual([kind])
  })

  it('a close from before the first titles asks for an opening, and the opening solves it', () => {
    const closed = (transactions: Transaction[]) =>
      portfolio(transactions, {
        wealthSnapshots: [{ id: 'sep', year: 2026, month: 9, balances: { broker: 1000 } }],
      })
    const bought = buy('t1', '2026-10-05', 'vwce', 10, 100)

    expect(november(closed([bought]), closes).reasons).toEqual([
      { kind: 'missing-opening', before: { year: 2026, month: 10 }, instrumentId: 'vwce' },
    ])
    expect(november(closed([bought, opening]), closes)).toMatchObject({
      status: 'priced',
      value: 14 * 120,
      reasons: [],
    })
  })

  it('operations with titles and no instrument are told apart', () => {
    const lost = { ...buy('t1', '2026-10-05', 'vwce', 10, 100), instrumentId: undefined }
    const known = buy('t2', '2026-10-06', 'vwce', 1, 100)

    expect(november(portfolio([lost, known]), closes).reasons).toEqual([
      { kind: 'missing-instrument', movementIds: ['t1'] },
    ])
  })

  it('no account is left to do without a reason', () => {
    let seed = 703
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
    const movement = (index: number): Transaction => {
      const month = pick(['01', '04', '08', '10', '11'])
      const units = pick([0, 0, 1, 5, 20])
      const tx = buy(`t${index}`, `${pick([2025, 2026])}-${month}-10`, 'vwce', units, 100)
      const side = pick(['buy', 'buy', 'sell', 'opening', undefined] as const)
      const amount = side === 'opening' ? 0 : (units || 3) * (side === 'sell' ? -130 : 100)
      return { ...tx, side, amount, instrumentId: pick(['vwce', 'plan', 'gone', undefined]) }
    }
    const silent: unknown[] = []
    let left = 0
    for (let round = 0; round < 3000; round++) {
      const state = portfolio(
        Array.from({ length: Math.floor(random() * 5) }, (_, index) => movement(index)),
        {
          accounts: [
            {
              kind: 'investment',
              id: 'broker',
              name: 'Bróker',
              openingBalance: pick([0, 0, 400, -50]),
            },
          ],
          wealthSnapshots: [
            { year: 2025, month: 12 as Month },
            { year: 2026, month: 9 as Month },
          ]
            .filter(() => random() < 0.4)
            .map((at) => ({ id: `${at.year}`, ...at, balances: { broker: pick([0, 700, 2000]) } })),
        },
      )
      const splits = { vwce: pick([[], ['2026-06-01'], null]) }
      const { status, reasons } = november(state, pick([closes, {}]), splits)
      if (status !== 'partial' && status !== 'unpriced') continue
      left++
      if (!reasons.length) silent.push(state)
    }
    expect(left).toBeGreaterThan(1000)
    expect(silent).toEqual([])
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
    expect(prices({})).toEqual({ vwce: { amount: 130, doubtful: false } })
    expect(prices({ currency: 'USD' })).toEqual({ vwce: { amount: 117, doubtful: false } })
  })

  it.each([
    ['its source has not confirmed for an hour', { fetchedAt: '2026-12-05T11:00:00Z' }, false],
    ['is the last one known because its source failed', { isFallback: true as const }, false],
    ['stopped trading weeks ago', { timestamp: '2026-11-10T10:00:00Z' }, false],
    ['needs a rate that is late', { currency: 'USD' }, true],
  ])('a quote that %s is to be checked', (_, patch, stale) => {
    expect(prices(patch, stale)).toMatchObject({ vwce: { doubtful: true } })
  })
})
