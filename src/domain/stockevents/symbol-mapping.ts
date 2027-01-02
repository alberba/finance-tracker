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
export const CRYPTO_SUFFIX = 'CRYPTO'

/** A mapping as the database or the bootstrap hold it, with its flags already read. */
export function storedMapping(row: {
  id: string
  version?: number
  instrumentId: string | null
  stockeventsSymbol: string
  sync: boolean
  watchlistId?: string | null
  hidden: boolean
}): StockEventsSymbolMapping {
  const ticker = row.stockeventsSymbol.toUpperCase()
  return {
    id: row.id,
    ...(row.version !== undefined ? { version: row.version } : {}),
    instrumentId: row.instrumentId,
    symbol: ticker,
    sync: row.sync,
    watchlistId: row.watchlistId ?? '',
    targetSymbol: ticker,
    hidden: row.hidden,
  }
}

type MatchedInstrument = Pick<Instrument, 'id' | 'symbol' | 'market' | 'type'>
type NamedInstrument = Pick<Transaction, 'symbol' | 'instrumentId'>

/**
 * The saved mapping of an instrument, on or off: the one that names it. One that names none was
 * saved before they did, and is inferred from its ticker. Mappings keep the ticker of Stock Events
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
  const namesakes = instruments.filter((item) => normalizeSymbol(item.symbol) === wanted)
  const instrument =
    namesakes.find((item) => item.id === instrumentId) ??
    (namesakes.length === 1 ? namesakes[0] : undefined)
  const ownerId = instrumentId ?? instrument?.id
  const own = ownerId && mappings.find((mapping) => mapping.instrumentId === ownerId)
  if (own) return own
  const unnamed = mappings.filter((mapping) => !mapping.instrumentId)
  const exact = unnamed.find((mapping) => mapping.symbol === wanted)
  if (exact) return exact
  if (!instrument && namesakes.length) return null

  // A symbol with no instrument yet is the one that saving it would create.
  const suffix = suffixFor(instrument ?? { market: '', type: inferInstrumentType(wanted) })
  const wantsCoin = suffix === CRYPTO_SUFFIX
  const candidates = unnamed.filter((mapping) => {
    const ticker = splitTicker(mapping.symbol)
    return (
      ticker?.symbol === wanted &&
      (ticker.suffix === CRYPTO_SUFFIX) === wantsCoin &&
      // It is the exact match of another instrument.
      !instruments.some((item) => normalizeSymbol(item.symbol) === mapping.symbol)
    )
  })
  const rivals = namesakes.filter((item) => (suffixFor(item) === CRYPTO_SUFFIX) === wantsCoin)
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

/**
 * What already uses a ticker: the mapping that holds it, and the instrument that one sends, if it
 * is not `instrumentId`. A mapping nobody uses has no instrument.
 */
export function tickerHolder<T extends MatchedInstrument>(
  mappings: readonly StockEventsSymbolMapping[],
  instruments: readonly T[],
  ticker: string,
  instrumentId: string,
): { mapping: StockEventsSymbolMapping; usedBy: T | undefined } | null {
  const mapping = mappings.find((item) => item.symbol === normalizeSymbol(ticker))
  if (!mapping) return null
  const usedBy = instruments.find(
    ({ id, symbol }) =>
      id !== instrumentId &&
      findMapping(mappings, instruments, { symbol, instrumentId: id }) === mapping,
  )
  return { mapping, usedBy }
}

/** Pointing a coin at another price source can change its type, never its market. */
export function isCoin({ market, type }: Pick<Instrument, 'market' | 'type'>): boolean {
  return type === 'crypto' || market === CRYPTO_MARKET
}

/** A single letter after the dot is a share class (BRK.B), part of the symbol. */
export function splitTicker(ticker: string): { symbol: string; suffix: string } | null {
  const [, symbol, suffix] = /^(.+)\.([A-Z]{2,})$/.exec(ticker) ?? []
  return symbol ? { symbol, suffix } : null
}

/** The suffix an instrument's own market would have; empty when it is unknown. */
function suffixFor(instrument: Pick<Instrument, 'market' | 'type'>): string {
  return isCoin(instrument) ? CRYPTO_SUFFIX : marketKeyFor(instrument.market)
}
