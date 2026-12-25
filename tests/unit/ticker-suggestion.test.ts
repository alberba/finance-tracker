import { describe, expect, it } from 'vitest'

import { suggestYahooTicker } from '../../src/domain/investment/ticker-suggestion'

// Results as Yahoo's search returned them on 2026-11-28.
const candidates = (...rows: Array<[string, string]>) =>
  rows.map(([symbol, type]) => ({ symbol, type }))

describe('símbolo de Yahoo propuesto a partir del de los movimientos', () => {
  it('propone la bolsa en euros antes que EE. UU. o Londres, y nunca otro valor parecido', () => {
    expect(
      suggestYahooTicker(
        'IQQI',
        candidates(['IQQI', 'ETF'], ['IQQI.MU', 'ETF'], ['IQQI.DE', 'ETF'], ['IQQID.XD', 'ETF']),
        'EUR',
      ),
    ).toBe('IQQI.DE')
    expect(
      suggestYahooTicker('AGED', candidates(['AGED.L', 'ETF'], ['AGED.MI', 'ETF']), 'EUR'),
    ).toBe('AGED.MI')
    expect(
      suggestYahooTicker(
        'AMZN',
        candidates(['AMZU', 'ETF'], ['AMZN', 'EQUITY'], ['AMZN.TO', 'EQUITY']),
        'EUR',
      ),
    ).toBe('AMZN')
  })

  it.each([
    ['EUR', 'BTC-EUR'],
    ['USD', 'BTC-USD'],
    // Yahoo no tiene BTC-CHF.
    ['CHF', 'BTC-EUR'],
  ])('con la moneda base %s propone %s para una criptomoneda', (currency, ticker) => {
    expect(
      suggestYahooTicker(
        'BTC',
        candidates(['BTC-USD', 'CRYPTOCURRENCY'], ['BTC=F', 'FUTURE'], ['GBTC', 'ETF']),
        currency,
      ),
    ).toBe(ticker)
  })
})
