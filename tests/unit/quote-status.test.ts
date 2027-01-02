import { describe, expect, it } from 'vitest'

import { summarizeQuoteStatus } from '../../src/domain/investment/quote-status'
import {
  buildPortfolioValuation,
  type InstrumentValuation,
} from '../../src/domain/investment/valuation'
import type { Quote } from '../../src/scripts/types'

function quote(timestamp: string): Quote {
  return {
    instrumentId: 'vwce',
    price: 1,
    currency: 'EUR',
    timestamp,
    fetchedAt: timestamp,
    dataType: 'unknown',
    source: 'test',
    status: 'fresh',
    isStale: false,
    previousClose: null,
    changePercent: null,
  }
}

function valuation(
  status: InstrumentValuation['status'],
  timestamp: string | null,
): Pick<InstrumentValuation, 'status' | 'quote'> {
  return {
    status,
    quote: timestamp ? quote(timestamp) : null,
  }
}

describe('summarizeQuoteStatus', () => {
  it('está retrasado si alguna cotización lo está', () => {
    expect(
      summarizeQuoteStatus([
        valuation('fresh', '2026-09-26T08:42:00Z'),
        valuation('stale', '2026-09-25T08:00:00Z'),
      ]),
    ).toMatchObject({ status: 'stale', label: 'Cotizaciones retrasadas', tone: 'warn' })
  })

  it('un instrumento sin cotización no cuenta como retraso', () => {
    expect(
      summarizeQuoteStatus([
        valuation('fresh', '2026-09-26T08:42:00Z'),
        valuation('unavailable', null),
      ]),
    ).toMatchObject({ status: 'fresh', latest: '2026-09-26T08:42:00.000Z' })
  })
})

describe('con el mercado cerrado', () => {
  const closed: Quote = {
    ...quote('2026-12-23T16:35:00Z'),
    fetchedAt: '2026-12-27T11:55:00Z',
    status: 'stale',
    isStale: true,
    marketClosed: true,
  }
  const statusOf = (vwce: Quote) =>
    buildPortfolioValuation(
      {
        currency: 'EUR',
        transactions: [],
        quotes: { vwce },
        instruments: [
          {
            id: 'vwce',
            type: 'etf',
            symbol: 'VWCE',
            market: 'XETRA',
            currency: 'EUR',
            provider: 'yahoo',
            active: true,
          },
        ],
      },
      { now: new Date('2026-12-27T12:00:00Z') },
    ).instruments[0].status

  it('el último precio posible no va retrasado', () => {
    expect(statusOf(closed)).toBe('fresh')
  })

  it.each([
    ['no se sabe si el mercado está cerrado', { marketClosed: undefined }],
    ['se consultó hace rato y puede haber abierto', { fetchedAt: '2026-12-27T11:00:00Z' }],
    ['la fuente ha fallado', { isFallback: true }],
    ['el precio es más viejo que cualquier puente', { timestamp: '2026-12-01T16:35:00Z' }],
  ] as const)('va retrasado si %s', (_, change) => {
    expect(statusOf({ ...closed, ...change })).toBe('stale')
  })
})
