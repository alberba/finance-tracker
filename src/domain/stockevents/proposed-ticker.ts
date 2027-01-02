import type { Instrument } from '../../scripts/types'
import { normalizeSymbol } from '../investment/symbol-matching'
import { CRYPTO_SUFFIX, isCoin, splitTicker } from './symbol-mapping'

/** The suffix Stock Events gives each market, by the names it is written with. The US has none. */
const MARKET_SUFFIXES: Readonly<Record<string, string>> = {
  XETRA: 'XETRA',
  XETR: 'XETRA',
  MILAN: 'MI',
  MILÁN: 'MI',
  MIL: 'MI',
  XMIL: 'MI',
  LONDON: 'LSE',
  LONDRES: 'LSE',
  LSE: 'LSE',
  XLON: 'LSE',
}

/** The same, by the suffix of the ticker it is quoted with, for an instrument with no market. */
const QUOTE_SUFFIXES: Readonly<Record<string, string>> = { DE: 'XETRA', MI: 'MI', L: 'LSE' }

function marketSuffix({ market, quoteSymbol }: Pick<Instrument, 'market' | 'quoteSymbol'>) {
  const name = normalizeSymbol(market)
  if (name) return MARKET_SUFFIXES[name]
  const [, suffix] = /\.([A-Z]+)$/.exec(normalizeSymbol(quoteSymbol)) ?? []
  return QUOTE_SUFFIXES[suffix]
}

/** The ticker to propose for an instrument with no mapping: its bare symbol when its market is unknown. */
export function proposeTicker(
  instrument: Pick<Instrument, 'symbol' | 'market' | 'type' | 'quoteSymbol'>,
): string {
  const symbol = normalizeSymbol(instrument.symbol)
  if (!symbol || splitTicker(symbol)) return symbol
  const suffix = isCoin(instrument) ? CRYPTO_SUFFIX : marketSuffix(instrument)
  return suffix ? `${symbol}.${suffix}` : symbol
}
