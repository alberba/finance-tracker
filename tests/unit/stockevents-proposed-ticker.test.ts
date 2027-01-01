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
