import { isInstrumentType, type InstrumentQuoteSource } from '../../scripts/types'

/** The longest symbol the market lookups accept. */
const MAX_SYMBOL_LENGTH = 40

/**
 * The instrument a market request names (`symbol`, `quoteSymbol`, `type`,
 * `currency`); null when the symbol or the type is not valid.
 */
export function parseInstrumentQuery(params: URLSearchParams): InstrumentQuoteSource | null {
  const symbol = params.get('symbol')?.trim() ?? ''
  const type = params.get('type')
  if (!symbol || symbol.length > MAX_SYMBOL_LENGTH || !isInstrumentType(type)) return null
  return {
    symbol,
    quoteSymbol: params.get('quoteSymbol')?.trim() || undefined,
    type,
    currency: params.get('currency')?.trim() || 'EUR',
  }
}

/** A calendar day, «2026-12-23», the exchange rates can be asked for. */
export function isMarketDay(day: string | null): day is string {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !isMarketYear(Number(day.slice(0, 4)))) {
    return false
  }
  const time = Date.parse(day)
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(day)
}

/** A year the monthly closes can be asked for. */
export function isMarketYear(year: number): boolean {
  return Number.isInteger(year) && year >= 1990 && year <= 2100
}
