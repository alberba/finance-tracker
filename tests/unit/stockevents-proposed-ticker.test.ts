import { expect, it } from 'vitest'
import { proposeTicker } from '../../src/domain/stockevents/proposed-ticker'

it.each([
  ['BTC', 'cripto', 'crypto', 'BTC.CRYPTO'],
  ['BTC', 'cripto', 'etf', 'BTC.CRYPTO'],
  ['PPFB', 'XETRA', 'etf', 'PPFB.XETRA'],
  ['PPFB', 'xetr', 'etf', 'PPFB.XETRA'],
  ['AGED', 'Milán', 'etf', 'AGED.MI'],
  ['SSLN', 'XLON', 'etf', 'SSLN.LSE'],
  ['AMZN', 'NASDAQ', 'stock', 'AMZN'],
  ['PPFB', '', 'etf', 'PPFB'],
  ['PPFB', 'Ámsterdam', 'etf', 'PPFB'],
  ['BRK.B', 'XETRA', 'stock', 'BRK.B.XETRA'],
  ['AGED.MI', 'MILAN', 'etf', 'AGED.MI'],
] as const)('%s en «%s» (%s) propone %s', (symbol, market, type, ticker) => {
  expect(proposeTicker({ symbol, market, type })).toBe(ticker)
})

it.each([
  ['', 'PPFB.DE', 'PPFB.XETRA'],
  ['', 'ppfb.mi', 'PPFB.MI'],
  ['', 'PPFB.L', 'PPFB.LSE'],
  ['', 'PPFB.AS', 'PPFB'],
  ['', 'PPFB', 'PPFB'],
  ['Milán', 'PPFB.DE', 'PPFB.MI'],
  ['Ámsterdam', 'PPFB.DE', 'PPFB'],
])('con mercado «%s» y cotización %s propone %s', (market, quoteSymbol, ticker) => {
  expect(proposeTicker({ symbol: 'PPFB', market, type: 'etf', quoteSymbol })).toBe(ticker)
})
