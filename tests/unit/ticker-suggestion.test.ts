import { describe, expect, it } from 'vitest'

import { pairsToSearch, suggestYahooTicker } from '../../src/domain/investment/ticker-suggestion'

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
    ['USD', ['BTC-USD', 'BTC-EUR', 'BTC-GBP'], 'BTC-USD'],
    ['GBP', ['BTC-USD', 'BTC-EUR', 'BTC-GBP'], 'BTC-GBP'],
    ['CHF', ['BTC-USD', 'BTC-EUR'], 'BTC-EUR'],
    ['EUR', ['BTC-USD'], 'BTC-USD'],
  ])('con la moneda base %s y los pares %j propone %s', (currency, pairs, ticker) => {
    const found = candidates(
      ['BTC=F', 'FUTURE'],
      ['GBTC', 'ETF'],
      ...pairs.map((pair): [string, string] => [pair, 'CRYPTOCURRENCY']),
    )
    expect(suggestYahooTicker('BTC', found, currency)).toBe(ticker)
  })

  it.each([
    ['la moneda base y luego el euro', 'GBP', ['BTC-USD'], ['BTC-GBP', 'BTC-EUR']],
    ['solo la moneda base si el euro ya está', 'GBP', ['BTC-USD', 'BTC-EUR'], ['BTC-GBP']],
    ['el euro una sola vez', 'EUR', ['BTC-USD'], ['BTC-EUR']],
    ['nada si ya está el propio', 'USD', ['BTC-USD'], []],
    ['nada si no hay ningún par', 'GBP', [], []],
  ])('de una criptomoneda busca %s', (_case, currency, pairs, wanted) => {
    const found = candidates(
      ['GBTC', 'ETF'],
      ...pairs.map((pair): [string, string] => [pair, 'CRYPTOCURRENCY']),
    )
    expect(pairsToSearch('BTC', found, currency)).toEqual(wanted)
  })
})
