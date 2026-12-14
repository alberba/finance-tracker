import type { Instrument, Quote, State, Transaction } from '../../scripts/types'
import { round2, round8 } from '../../lib/number'
import { isTrade } from '../transactions/movement-types'

export interface InstrumentValuation {
  instrument: Instrument
  quote: Quote | null
  units: number
  value: number
  dailyChangePercent: number | null
  isStale: boolean
  status: 'fresh' | 'stale' | 'unavailable'
}

export interface PortfolioValuation {
  baseCurrency: string
  totalValue: number
  dailyChangePercent: number | null
  instruments: InstrumentValuation[]
}

export interface ValuationOptions {
  now?: Date
  maxAgeMinutes?: number
  fxRates?: Record<string, number>
}

/**
 * Units held of an instrument (#622, ADR 0012): only its movements count —
 * buys and openings add, sales subtract — with no stored starting units.
 */
export function calculateInstrumentUnits(
  instrument: Instrument,
  transactions: Transaction[],
): number {
  return round8(
    transactions.reduce((total, transaction) => {
      if (!isTransactionForInstrument(transaction, instrument)) return total
      const units = Number(transaction.units || 0)
      if (!Number.isFinite(units) || units <= 0) return total
      return total + (transaction.side === 'sell' ? -units : units)
    }, 0),
  )
}

function isTransactionForInstrument(transaction: Transaction, instrument: Instrument): boolean {
  return isTrade(transaction.type) && transaction.instrumentId === instrument.id
}

/**
 * What one unit was last traded at, in the base currency: the latest
 * operation's price (an opening's is its cost price). The valuation of an
 * instrument with no price source (#622, ADR 0012).
 */
export function lastOperationUnitPrice(
  transactions: readonly Transaction[],
  instrumentId: string,
  baseCurrency: string,
  fxRates: Record<string, number> = {},
  destinationAccountId?: string,
): number | null {
  const latest = transactions
    .filter(
      (transaction) =>
        isTrade(transaction.type) &&
        transaction.instrumentId === instrumentId &&
        (!destinationAccountId || transaction.destinationAccountId === destinationAccountId) &&
        Number.isFinite(Number(transaction.unitPrice)) &&
        Number(transaction.unitPrice) > 0,
    )
    .toSorted(
      (left, right) =>
        String(left.date).localeCompare(String(right.date)) ||
        String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? '')) ||
        String(left.id).localeCompare(String(right.id)),
    )
    .at(-1)
  if (!latest) return null
  const currency = String(latest.movementCurrency || 'EUR').toUpperCase()
  return Number(latest.unitPrice) * getExchangeRate(currency, baseCurrency, fxRates)
}

export function buildPortfolioValuation(
  state: Pick<State, 'currency' | 'instruments' | 'quotes' | 'transactions'>,
  options: ValuationOptions = {},
): PortfolioValuation {
  const baseCurrency = String(state.currency || 'EUR').toUpperCase()
  const now = options.now || new Date()
  const maxAgeMinutes = options.maxAgeMinutes ?? 15
  const valuations = state.instruments
    .filter((instrument) => instrument.active)
    .map((instrument) =>
      buildInstrumentValuation(
        state,
        instrument,
        baseCurrency,
        now,
        maxAgeMinutes,
        options.fxRates || {},
      ),
    )

  const totalValue = round2(valuations.reduce((total, valuation) => total + valuation.value, 0))
  const dailyChangePercent = calculateWeightedChange(valuations)
  return { baseCurrency, totalValue, dailyChangePercent, instruments: valuations }
}

function buildInstrumentValuation(
  state: Pick<State, 'quotes' | 'transactions'>,
  instrument: Instrument,
  baseCurrency: string,
  now: Date,
  maxAgeMinutes: number,
  fxRates: Record<string, number>,
): InstrumentValuation {
  const quote = state.quotes[instrument.id] || null
  const units = calculateInstrumentUnits(instrument, state.transactions)
  // No price source: valued at the last operation's price (#622).
  const unitPrice =
    quoteUnitPrice(quote, instrument, baseCurrency, fxRates) ??
    (instrument.provider
      ? null
      : lastOperationUnitPrice(state.transactions, instrument.id, baseCurrency, fxRates))
  const value = unitPrice === null ? 0 : round2(units * unitPrice)
  const staleByAge = quote ? isQuoteStale(quote, now, maxAgeMinutes) : true
  const status =
    !quote || quote.status === 'unavailable'
      ? 'unavailable'
      : staleByAge || quote.isStale
        ? 'stale'
        : 'fresh'

  return {
    instrument,
    quote,
    units,
    value,
    dailyChangePercent: quote?.changePercent ?? null,
    isStale: status !== 'fresh',
    status,
  }
}

/** What one unit of an instrument is worth in the base currency; null without a usable quote. */
export function quoteUnitPrice(
  quote: Quote | null | undefined,
  instrument: Pick<Instrument, 'currency'>,
  baseCurrency: string,
  fxRates: Record<string, number> = {},
): number | null {
  if (!quote || quote.status === 'unavailable') return null
  const quoteCurrency = quote.currency || instrument.currency || baseCurrency
  return quote.price * getExchangeRate(quoteCurrency, baseCurrency, fxRates)
}

export function isQuoteStale(quote: Quote, now = new Date(), maxAgeMinutes = 15): boolean {
  const timestamp = Date.parse(quote.timestamp)
  if (!Number.isFinite(timestamp)) return true
  return now.getTime() - timestamp > maxAgeMinutes * 60_000
}

export function getExchangeRate(
  fromCurrency: string,
  toCurrency: string,
  fxRates: Record<string, number>,
): number {
  if (fromCurrency === toCurrency) return 1
  const rate = Number(fxRates[`${fromCurrency}/${toCurrency}`] || fxRates[fromCurrency])
  return Number.isFinite(rate) && rate > 0 ? rate : 1
}

function calculateWeightedChange(valuations: InstrumentValuation[]): number | null {
  const priced = valuations.filter(
    (valuation) => valuation.value > 0 && valuation.dailyChangePercent !== null,
  )
  const denominator = priced.reduce((total, valuation) => total + valuation.value, 0)
  if (!denominator) return null
  return round2(
    priced.reduce(
      (total, valuation) => total + valuation.value * Number(valuation.dailyChangePercent || 0),
      0,
    ) / denominator,
  )
}
