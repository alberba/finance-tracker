import type { Instrument, Quote, State, Transaction } from '../../scripts/types'
import { round2, round8 } from '../../lib/number'
import { priceCurrencyOf } from './operation-exchange'
import { isTrade } from '../transactions/movement-types'
import { baseCurrencyOf, convertAmount, isCurrencyCode, type ExchangeRates } from './exchange-rates'

export interface InstrumentValuation {
  instrument: Instrument
  quote: Quote | null
  units: number
  /** In the base currency; 0 when `priced` is false. */
  value: number
  /** There is a price and, in another currency, a rate to convert it. */
  priced: boolean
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
  fxRates?: ExchangeRates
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

/** A price in the currency it is given in. */
export interface UnitPrice {
  amount: number
  currency: string
}

/**
 * What one unit was last traded at: the latest operation's price (an
 * opening's is its cost price). The valuation of an instrument with no price
 * source (#622, ADR 0012).
 */
function lastOperationPrice(
  transactions: readonly Transaction[],
  instrumentId: string,
  baseCurrency: string,
  destinationAccountId?: string,
): UnitPrice | null {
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
  return {
    amount: Number(latest.unitPrice),
    currency: priceCurrencyOf(latest, baseCurrency),
  }
}

/** What an instrument's quote says one unit is worth; null without a usable one. */
export function quotePrice(
  quote: Quote | null | undefined,
  instrument: Pick<Instrument, 'currency'>,
  baseCurrency: string,
): UnitPrice | null {
  if (!quote || quote.status === 'unavailable') return null
  return {
    amount: quote.price,
    currency: String(quote.currency || instrument.currency || baseCurrency).toUpperCase(),
  }
}

/**
 * Today's price of an instrument in its own currency: its quote or, with no
 * price source, its last operation (only in `accountId` when given). Null
 * when it has a source but no usable quote.
 */
export function currentUnitPrice(
  state: Pick<State, 'currency' | 'quotes' | 'transactions'>,
  instrument: Instrument,
  options: { quotes?: boolean; accountId?: string } = {},
): UnitPrice | null {
  const baseCurrency = baseCurrencyOf(state)
  const quoted =
    options.quotes === false
      ? null
      : quotePrice(state.quotes[instrument.id], instrument, baseCurrency)
  if (quoted || instrument.provider) return quoted
  return lastOperationPrice(state.transactions, instrument.id, baseCurrency, options.accountId)
}

/** The currencies other than the base one that valuing the portfolio needs a rate for, sorted. */
export function foreignPriceCurrencies(
  state: Pick<State, 'accounts' | 'currency' | 'instruments' | 'quotes' | 'transactions'>,
): string[] {
  const baseCurrency = baseCurrencyOf(state)
  const accountIds = state.accounts
    .filter((account) => account.kind === 'investment')
    .map((account) => account.id)
  const currencies = new Set(
    state.instruments.flatMap((instrument) =>
      // Without a source each account has its own last operation, in its own currency.
      [undefined, ...(instrument.provider ? [] : accountIds)].flatMap(
        (accountId) => currentUnitPrice(state, instrument, { accountId })?.currency ?? [],
      ),
    ),
  )
  currencies.delete(baseCurrency)
  return [...currencies].filter(isCurrencyCode).toSorted()
}

export function buildPortfolioValuation(
  state: Pick<State, 'currency' | 'instruments' | 'quotes' | 'transactions'>,
  options: ValuationOptions = {},
): PortfolioValuation {
  const baseCurrency = baseCurrencyOf(state)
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
        options.fxRates,
      ),
    )

  const totalValue = round2(valuations.reduce((total, valuation) => total + valuation.value, 0))
  const dailyChangePercent = calculateWeightedChange(valuations)
  return { baseCurrency, totalValue, dailyChangePercent, instruments: valuations }
}

function buildInstrumentValuation(
  state: Pick<State, 'currency' | 'quotes' | 'transactions'>,
  instrument: Instrument,
  baseCurrency: string,
  now: Date,
  maxAgeMinutes: number,
  fxRates: ExchangeRates | undefined,
): InstrumentValuation {
  const quote = state.quotes[instrument.id] || null
  const units = calculateInstrumentUnits(instrument, state.transactions)
  const price = currentUnitPrice(state, instrument)
  const unitPrice = price && convertAmount(price.amount, price.currency, baseCurrency, fxRates)
  const value = unitPrice === null ? 0 : round2(units * unitPrice)
  const staleByAge = quote ? isQuoteStale(quote, now, maxAgeMinutes) : true
  const status =
    !quote || quote.status === 'unavailable'
      ? 'unavailable'
      : (staleByAge || quote.isStale) && !isLastPossiblePrice(quote, now, maxAgeMinutes)
        ? 'stale'
        : 'fresh'

  return {
    instrument,
    quote,
    units,
    value,
    priced: unitPrice !== null,
    dailyChangePercent: quote?.changePercent ?? null,
    isStale: status !== 'fresh',
    status,
  }
}

/** Easter and Christmas close a market for up to five days; an older price is a halted or dropped symbol's. */
const LONGEST_CLOSURE_MINUTES = 5 * 24 * 60

/** The source said its market was closed, and not so long ago that it may have opened since. */
function isLastPossiblePrice(quote: Quote, now: Date, maxAgeMinutes: number): boolean {
  if (!quote.marketClosed || quote.isFallback) return false
  if (isQuoteStale(quote, now, LONGEST_CLOSURE_MINUTES)) return false
  return now.getTime() - Date.parse(quote.fetchedAt) <= maxAgeMinutes * 60_000
}

export function isQuoteStale(quote: Quote, now = new Date(), maxAgeMinutes = 15): boolean {
  const timestamp = Date.parse(quote.timestamp)
  if (!Number.isFinite(timestamp)) return true
  return now.getTime() - timestamp > maxAgeMinutes * 60_000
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
