import { normalizeSymbol } from './symbol-matching'

/** One result of the symbol search (`/api/market/search`). */
export interface SymbolCandidate {
  symbol: string
  type: string
}

// Exchanges in the order a portfolio in euros is best quoted from: Xetra,
// Milan, Amsterdam, Paris, Madrid and the other euro markets, then the US (no
// suffix) and London, which quotes many ETFs in pence or dollars. Any other
// suffix (regional German exchanges, Toronto…) comes after all of them.
const SUFFIX_ORDER = ['DE', 'MI', 'AS', 'PA', 'MC', 'BR', 'LS', 'VI', 'HE', 'IR', '', 'L']

/** The pairs of the coin `base` among the results, in their order. */
const cryptoPairs = (base: string, candidates: readonly SymbolCandidate[]): string[] =>
  candidates
    .filter((candidate) => candidate.type.toUpperCase() === 'CRYPTOCURRENCY')
    .map((candidate) => normalizeSymbol(candidate.symbol))
    .filter((pair) => pair.split('-')[0] === base)

/** The pairs a coin is best quoted by: in `currency`, then in euros. */
const preferredPairs = (base: string, currency: string): string[] => [
  ...new Set([`${base}-${normalizeSymbol(currency)}`, `${base}-EUR`]),
]

/**
 * The pairs to search by name before proposing one, best first: searching a coin
 * only finds its pair in dollars, though Yahoo may have others. None for what is
 * not a coin, nor once a better pair is among the results.
 */
export function pairsToSearch(
  symbol: string,
  candidates: readonly SymbolCandidate[],
  currency: string,
): string[] {
  const base = normalizeSymbol(symbol)
  const found = cryptoPairs(base, candidates)
  if (!found.length) return []
  const preferred = preferredPairs(base, currency)
  const best = preferred.findIndex((pair) => found.includes(pair))
  return best === -1 ? preferred : preferred.slice(0, best)
}

/**
 * The Yahoo ticker to propose for an asset whose movements carry `symbol`
 * (XDWH → XDWH.DE, BTC → BTC-EUR, AMZN → AMZN), from the search results; null
 * when no result is that same symbol on some exchange. A coin takes its pair in `currency`, else
 * the one in euros, else the first found: only pairs that exist.
 */
export function suggestYahooTicker(
  symbol: string,
  candidates: readonly SymbolCandidate[],
  currency: string,
): string | null {
  const base = normalizeSymbol(symbol)
  if (!base) return null
  const pairs = cryptoPairs(base, candidates)
  if (pairs.length) {
    return preferredPairs(base, currency).find((pair) => pairs.includes(pair)) ?? pairs[0]
  }

  const ranked = candidates
    .map((candidate) => normalizeSymbol(candidate.symbol))
    .filter((ticker) => ticker.split('.')[0] === base && !/[=^]/.test(ticker))
    .map((ticker) => {
      const suffix = ticker.includes('.') ? ticker.slice(ticker.indexOf('.') + 1) : ''
      const rank = SUFFIX_ORDER.indexOf(suffix)
      return { ticker, rank: rank === -1 ? SUFFIX_ORDER.length : rank }
    })
    .sort((a, b) => a.rank - b.rank)
  return ranked[0]?.ticker ?? null
}
