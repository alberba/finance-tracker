// Tipos de cambio (#504). «No hay tipo» es null: entre dos divisas distintas
// nunca se aplica 1.

/** What one unit of a currency is worth in another. */
export interface ExchangeRate {
  rate: number
  /** ISO day the rate is from: on a weekend, the last day with a market before it. */
  date: string
  /** No source answered: it is the last known rate. */
  stale: boolean
}

/** Rates by pair (`ratePair`): «USD/EUR» is what one dollar is worth in euros. */
export type ExchangeRates = Readonly<Record<string, ExchangeRate>>

/** The currency every total is in. */
export const baseCurrencyOf = (state: { currency: string }): string =>
  String(state.currency || 'EUR').toUpperCase()

/** Shaped like an ISO 4217 code: «€» or «EU», typed by hand, have no rate to ask for. */
export const isCurrencyCode = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z]{3}$/.test(value)

export const ratePair = (from: string, to: string): string => `${from}/${to}`

/** The rate of a pair of different currencies; null when it is not known. */
export function findExchangeRate(
  from: string,
  to: string,
  rates: ExchangeRates = {},
): ExchangeRate | null {
  const found = rates[ratePair(from, to)]
  return found && Number.isFinite(found.rate) && found.rate > 0 ? found : null
}

/** An amount in another currency; null when the rate is not known. */
export function convertAmount(
  amount: number,
  from: string,
  to: string,
  rates?: ExchangeRates,
): number | null {
  if (from === to) return amount
  const found = findExchangeRate(from, to, rates)
  return found ? amount * found.rate : null
}
