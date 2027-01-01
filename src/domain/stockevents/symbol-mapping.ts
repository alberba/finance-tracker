import type {
  Instrument,
  StockEventsSettings,
  StockEventsSymbolMapping,
  Transaction,
} from '../../scripts/types'
import {
  CRYPTO_MARKET,
  inferInstrumentType,
  marketKeyFor,
  normalizeSymbol,
} from '../investment/symbol-matching'

/** The suffix Stock Events gives every coin (BTC.CRYPTO). */
const CRYPTO_SUFFIX = 'CRYPTO'

type MatchedInstrument = Pick<Instrument, 'id' | 'symbol' | 'market' | 'type'>
type NamedInstrument = Pick<Transaction, 'symbol' | 'instrumentId'>

/**
 * The saved mapping of an instrument, on or off. Mappings keep the ticker of Stock Events
 * (PPFB.XETRA) and instruments a bare symbol (ADR 0012), so without an exact match it is the one
 * whose ticker is that symbol plus an exchange. Null when more than one could be and the market
 * does not settle it: a movement is never sent to a doubtful ticker.
 */
export function findMapping(
  mappings: readonly StockEventsSymbolMapping[],
  instruments: readonly MatchedInstrument[],
  { symbol, instrumentId }: NamedInstrument,
): StockEventsSymbolMapping | null {
  const wanted = normalizeSymbol(symbol)
  if (!wanted) return null
  const exact = mappings.find((mapping) => mapping.symbol === wanted)
  if (exact) return exact

  const namesakes = instruments.filter((item) => normalizeSymbol(item.symbol) === wanted)
  const instrument =
    namesakes.find((item) => item.id === instrumentId) ??
    (namesakes.length === 1 ? namesakes[0] : undefined)
  if (!instrument && namesakes.length) return null

  // A symbol with no instrument yet is the one that saving it would create.
  const suffix = suffixFor(instrument ?? { market: '', type: inferInstrumentType(wanted) })
  const isCoin = suffix === CRYPTO_SUFFIX
  const candidates = mappings.filter((mapping) => {
    const ticker = splitTicker(mapping.symbol)
    return (
      ticker?.symbol === wanted &&
      (ticker.suffix === CRYPTO_SUFFIX) === isCoin &&
      // It is the exact match of another instrument.
      !instruments.some((item) => normalizeSymbol(item.symbol) === mapping.symbol)
    )
  })
  const rivals = namesakes.filter((item) => (suffixFor(item) === CRYPTO_SUFFIX) === isCoin)
  if (candidates.length === 1 && rivals.length <= 1) return candidates[0]
  return candidates.find((mapping) => splitTicker(mapping.symbol)?.suffix === suffix) ?? null
}

/** The mapping a movement is sent with: null when it is off or has no list. */
export function findSyncedMapping(
  settings: StockEventsSettings,
  instruments: readonly MatchedInstrument[],
  named: NamedInstrument,
): StockEventsSymbolMapping | null {
  if (!settings.enabled) return null
  const mapping = findMapping(settings.symbolMappings, instruments, named)
  return mapping?.sync && mapping.watchlistId ? mapping : null
}

/** A single letter after the dot is a share class (BRK.B), part of the symbol. */
function splitTicker(ticker: string): { symbol: string; suffix: string } | null {
  const [, symbol, suffix] = /^(.+)\.([A-Z]{2,})$/.exec(ticker) ?? []
  return symbol ? { symbol, suffix } : null
}

/** The suffix an instrument's own market would have; empty when it is unknown. */
function suffixFor({ market, type }: Pick<Instrument, 'market' | 'type'>): string {
  // Pointing a coin at another price source can change its type, never its market.
  const isCoin = type === 'crypto' || market === CRYPTO_MARKET
  return isCoin ? CRYPTO_SUFFIX : marketKeyFor(market)
}
