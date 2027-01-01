import type { StockEventsSymbolMapping } from '../../src/scripts/types'

/** A mapping as the State holds it, sent to a list and saved before mappings knew their instrument. */
export function makeMapping(
  ticker: string,
  patch: Partial<StockEventsSymbolMapping> = {},
): StockEventsSymbolMapping {
  return {
    id: `mapping-${ticker}`,
    version: 1,
    instrumentId: null,
    symbol: ticker,
    targetSymbol: ticker,
    sync: true,
    watchlistId: 'wl-1',
    hidden: false,
    ...patch,
  }
}
