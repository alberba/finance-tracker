import type { Instrument, InstrumentQuoteSource, InstrumentType } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'

/** The market every crypto instrument shares (#622, ADR 0012): a crypto provider's `BTC` is that instrument, directly. */
export const CRYPTO_MARKET = 'cripto'

/**
 * The market an instrument belongs to, as its identity key part: crypto is
 * always `cripto`; anything else is the market as written, upper-cased
 * (empty when unknown, as for an instrument typed from the entry form).
 */
export function marketKeyFor(market: string | null | undefined, type?: string | null): string {
  return type === 'crypto'
    ? CRYPTO_MARKET
    : String(market ?? '')
        .trim()
        .toUpperCase()
}

/** The identity of an instrument (#622): visible symbol + market. */
export function instrumentIdentityKey(
  instrument: Pick<Instrument, 'symbol' | 'market' | 'type'>,
): string {
  return `${normalizeSymbol(instrument.symbol)}|${marketKeyFor(instrument.market, instrument.type)}`
}

/**
 * The instrument a typed symbol names: the exact (symbol, market) match,
 * or — when the market is not in play — the only instrument with that
 * symbol. `undefined` when several share the symbol under different
 * markets and none matches exactly: the caller creates a new one.
 */
export function findInstrumentByIdentity(
  instruments: readonly Pick<Instrument, 'id' | 'symbol' | 'market' | 'type'>[],
  symbol: string,
  market?: string | null,
  type?: InstrumentType | null,
): (typeof instruments)[number] | undefined {
  const wanted = `${normalizeSymbol(symbol)}|${marketKeyFor(market, type)}`
  const exact = instruments.find((instrument) => instrumentIdentityKey(instrument) === wanted)
  if (exact) return exact
  // An explicit market (even the empty one) asks for that exact identity;
  // only an unspecified market may fall back to the unique symbol match.
  if (market !== undefined || type === 'crypto') return undefined
  const bySymbol = instruments.filter(
    (instrument) => normalizeSymbol(instrument.symbol) === normalizeSymbol(symbol),
  )
  return bySymbol.length === 1 ? bySymbol[0] : undefined
}

export function symbolsMatchInstrument(
  transactionSymbol: unknown,
  instrument: Instrument,
): boolean {
  const normalizedTransactionSymbol = normalizeSymbol(transactionSymbol)
  const normalizedInstrumentSymbol = normalizeSymbol(instrument.symbol)
  if (normalizedTransactionSymbol === normalizedInstrumentSymbol) return true
  const normalizedQuoteSymbol = normalizeSymbol(instrument.quoteSymbol || instrument.symbol)
  if (normalizedTransactionSymbol === normalizedQuoteSymbol) return true
  if (String(instrument.provider ?? '').toLowerCase() !== 'yahoo') return false
  if (instrument.type === 'crypto') {
    return (
      stripCryptoQuoteCurrency(normalizedTransactionSymbol) ===
        stripCryptoQuoteCurrency(normalizedInstrumentSymbol) ||
      stripCryptoQuoteCurrency(normalizedTransactionSymbol) ===
        stripCryptoQuoteCurrency(normalizedQuoteSymbol)
    )
  }
  return (
    stripYahooMarketSuffix(normalizedTransactionSymbol) ===
      stripYahooMarketSuffix(normalizedInstrumentSymbol) ||
    stripYahooMarketSuffix(normalizedTransactionSymbol) ===
      stripYahooMarketSuffix(normalizedQuoteSymbol)
  )
}

/**
 * A movement that points at another instrument (or none, in old data)
 * whose symbol this instrument would take when linked. The account no
 * longer plays a part: the linking movement carries its own destination.
 */
export function isUnlinkedMovementForInstrument(
  transaction: { type: string; symbol?: string; categoryId?: string | null; instrumentId?: string },
  instrument: Instrument,
): boolean {
  if (!isTrade(transaction.type) || transaction.instrumentId === instrument.id) return false
  return symbolsMatchInstrument(transaction.symbol, instrument)
}

/**
 * The ids a "Vincular movimientos" request fixes at click time (#489). It is
 * computed once, from the state the user is looking at, so a late resolution
 * can never add a movement created afterwards.
 */
export function unlinkedMovementIdsForInstrument<
  T extends {
    id: string
    type: string
    symbol?: string
    categoryId?: string | null
    instrumentId?: string
  },
>(transactions: readonly T[], instrument: Instrument): string[] {
  return transactions
    .filter((transaction) => isUnlinkedMovementForInstrument(transaction, instrument))
    .map((transaction) => transaction.id)
}

/** A symbol as stored and compared: trimmed and upper case. */
export function normalizeSymbol(value: unknown): string {
  return String(value || '')
    .trim()
    .toUpperCase()
}

export function yahooQuoteSymbol(instrument: InstrumentQuoteSource): string {
  const symbol = normalizeSymbol(instrument.quoteSymbol || instrument.symbol)
  if (instrument.type !== 'crypto') return symbol
  if (symbol.includes('-')) return symbol
  if (symbol.includes('/')) return symbol.replace('/', '-')
  // Yahoo's bare BTC ticker is a listed security, not the cryptocurrency.
  return `${symbol}-${normalizeSymbol(instrument.currency) || 'EUR'}`
}

/** A visible label is not part of a quote's identity when its ticker is explicit. */
export function quoteSourceKey(
  instrument: Pick<
    Instrument,
    'symbol' | 'quoteSymbol' | 'type' | 'provider' | 'currency' | 'market'
  >,
): string {
  const ticker =
    instrument.provider === 'yahoo'
      ? yahooQuoteSymbol(instrument)
      : normalizeSymbol(instrument.quoteSymbol || instrument.symbol)
  return JSON.stringify([
    instrument.provider,
    instrument.type,
    ticker,
    instrument.currency,
    instrument.market,
  ])
}

function stripYahooMarketSuffix(symbol: string): string {
  return symbol.replace(/\.[A-Z]{2,5}$/, '')
}

function stripCryptoQuoteCurrency(symbol: string): string {
  return symbol.replace(/[-/][A-Z]{3}$/, '')
}

/** The coins known by their bare symbol, with their CoinGecko id. */
export const COINGECKO_IDS: ReadonlyMap<string, string> = new Map([
  ['BTC', 'bitcoin'],
  ['ETH', 'ethereum'],
  ['SOL', 'solana'],
  ['XRP', 'ripple'],
  ['ADA', 'cardano'],
  ['DOGE', 'dogecoin'],
  ['DOT', 'polkadot'],
  ['AVAX', 'avalanche-2'],
  ['LINK', 'chainlink'],
  ['USDT', 'tether'],
  ['USDC', 'usd-coin'],
  ['BNB', 'binancecoin'],
  ['LTC', 'litecoin'],
])

/** Other coins whose bare symbol is a security in dollars in Yahoo. */
const OTHER_COINS = new Set(['TRX', 'SUI', 'ATOM', 'NEAR', 'APT', 'BCH', 'ARB', 'VET'])

/** Whether a bare symbol is likely a coin, so a source found by it would be another asset. */
export const isCoinSymbol = (symbol: string): boolean =>
  COINGECKO_IDS.has(symbol) || OTHER_COINS.has(symbol)

/**
 * The kind of instrument a Yahoo or Morningstar ticker most likely is: a fund
 * for an ISIN or a `0P…` id (one price a day), crypto for a pair in any currency (`BTC-EUR`, `BTC-CAD`),
 * an ETF otherwise (shares and ETFs quote alike).
 */
export function inferInstrumentType(ticker: string): Instrument['type'] {
  const symbol = normalizeSymbol(ticker)
  if (/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(symbol) || /^0P[0-9A-Z]{8}(\..+)?$/.test(symbol)) return 'fund'
  if (/^[A-Z0-9]{2,10}-([A-Z]{3}|USDT)$/.test(symbol)) return 'crypto'
  return 'etf'
}
