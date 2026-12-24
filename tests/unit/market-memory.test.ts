import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  recallQuotes,
  rememberQuotes,
  type RememberedQuote,
} from '../../src/lib/client/market-memory'
import { memoryStorage } from '../helpers/memory-storage'

const remembered = (quote: Partial<RememberedQuote['quote']>): RememberedQuote => ({
  source: 'yahoo:VWCE.DE',
  quote: {
    instrumentId: 'vwce',
    price: 0,
    currency: 'EUR',
    timestamp: '2026-05-04T10:00:00.000Z',
    fetchedAt: '2026-05-04T10:00:00.000Z',
    dataType: 'unknown',
    source: 'unavailable',
    status: 'unavailable',
    isStale: true,
    previousClose: null,
    changePercent: null,
    ...quote,
  },
})

describe('últimas cotizaciones vistas en el dispositivo', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
  })

  afterEach(() => vi.unstubAllGlobals())

  it('descarta los ceros guardados de instrumentos sin precio y conserva los precios reales', () => {
    const priced = remembered({ price: 130, source: 'yahoo', status: 'fresh', isStale: false })
    rememberQuotes('user', {
      missing: remembered({}),
      relabelled: remembered({ status: 'stale', isFallback: true }),
      priced,
    })

    expect(recallQuotes('user')).toEqual({ priced })
  })
})
