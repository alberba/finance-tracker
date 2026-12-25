import { describe, expect, it } from 'vitest'

import {
  inferInstrumentType,
  symbolsMatchInstrument,
} from '../../src/domain/investment/symbol-matching'
import type { Instrument } from '../../src/scripts/types'

const bitcoin: Instrument = {
  id: 'bitcoin',
  type: 'crypto',
  symbol: 'BTC',
  quoteSymbol: 'BTC-EUR',
  market: 'cripto',
  currency: 'EUR',
  provider: 'yahoo',
  active: true,
}

describe('símbolos de cripto y pares de cotización Yahoo', () => {
  it.each([
    ['BTC-CAD', 'crypto'],
    ['BTC-EUR', 'crypto'],
    ['BTC-USDT', 'crypto'],
    ['BRK-B', 'etf'],
    ['BAC-PL', 'etf'],
    ['NOVO-B.CO', 'etf'],
  ])('guarda %s como %s', (ticker, type) => {
    expect(inferInstrumentType(ticker)).toBe(type)
  })

  it('reconoce los movimientos BTC al cotizar BTC-EUR', () => {
    expect(symbolsMatchInstrument('BTC', bitcoin)).toBe(true)
    expect(symbolsMatchInstrument('ETH', bitcoin)).toBe(false)
    expect(
      symbolsMatchInstrument('BTC', {
        ...bitcoin,
        type: 'etf',
        symbol: 'BTC-EUR',
        quoteSymbol: undefined,
      }),
    ).toBe(false)
  })
})
