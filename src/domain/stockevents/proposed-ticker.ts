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

/** The ticker to propose for an instrument with no mapping: its bare symbol when its market is unknown. */
export function proposeTicker(instrument: Pick<Instrument, 'symbol' | 'market' | 'type'>): string {
  const symbol = normalizeSymbol(instrument.symbol)
  if (!symbol || splitTicker(symbol)) return symbol
  const suffix = isCoin(instrument)
    ? CRYPTO_SUFFIX
    : MARKET_SUFFIXES[normalizeSymbol(instrument.market)]
  return suffix ? `${symbol}.${suffix}` : symbol
}
