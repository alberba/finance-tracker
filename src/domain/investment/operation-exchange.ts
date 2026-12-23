import { roundUnitPrice } from '../../lib/money'
import { parseDecimal, round2 } from '../../lib/number'
import type { OperationExchange } from '../../lib/operation'
import { computeInvestmentMovement } from '../../scripts/investment-movements'
import type { Transaction } from '../../scripts/types'
import { isTrade } from '../transactions/movement-types'
import { isCurrencyCode } from './exchange-rates'

// Una operación en otra divisa (#694, ADR 0014). El importe del movimiento va
// siempre en `movementCurrency`; el precio y la comisión, en la moneda de su
// cambio. Quien lea un precio o una comisión pasa por aquí.
//
// Una operación en divisa anterior a esto no tiene cambio: su importe ya se
// sumaba sin convertir y así sigue hasta que alguien la edite.

type OperationMoney = Pick<Transaction, 'movementCurrency' | 'exchange'>

/** The currency the price and the fee of an operation are in. */
export const priceCurrencyOf = (tx: OperationMoney, baseCurrency: string): string =>
  String(tx.exchange?.currency || tx.movementCurrency || baseCurrency).toUpperCase()

/** What turns its price and its fee into the currency of its amount. */
export const exchangeRateOf = (tx: OperationMoney): number => tx.exchange?.rate ?? 1

/** What it paid in fees, in the currency of its amount. */
export const convertedFee = (tx: OperationMoney & Pick<Transaction, 'fee'>): number =>
  round2((Number(tx.fee) || 0) * exchangeRateOf(tx))

export interface CurrencyAmount {
  /** Signed like the movement's amount. */
  amount: number
  currency: string
}

type MovementMoney = Pick<Transaction, 'type' | 'amount'> & Partial<Transaction>

/**
 * A movement's amount in the currency it was saved to be read in, and the
 * other one when it has two. Only for showing it: totals add `amount`.
 */
export function movementAmounts(
  tx: MovementMoney,
  baseCurrency: string,
): { main: CurrencyAmount; other: CurrencyAmount | null } {
  const base = { amount: Number(tx.amount) || 0, currency: baseCurrency }
  if (!isTrade(tx.type) || !tx.exchange || !tx.side) return { main: base, other: null }
  const own = {
    amount: computeInvestmentMovement({
      side: tx.side,
      symbol: '',
      units: Number(tx.units) || 0,
      unitPrice: Number(tx.unitPrice) || 0,
      fee: Number(tx.fee) || 0,
      currency: tx.exchange.currency,
    }).signedAmount,
    currency: tx.exchange.currency,
  }
  return tx.exchange.shownIn === 'operation'
    ? { main: own, other: base }
    : { main: base, other: own }
}

/** The currency, the rate and the amount to show of an operation, as its form gives them. */
export interface ExchangeInput {
  /** The currency the price and the fee are typed in. */
  currency: string
  /** What one unit of it is worth in the base currency; not read when it is the base one. */
  exchangeRate?: string
  shownIn?: OperationExchange['shownIn']
}

/**
 * The exchange an operation is saved with: none in the base currency. Without
 * a usable rate it cannot be saved, and `error` says what to ask for.
 */
export function readExchangeInput(
  input: ExchangeInput,
  baseCurrency: string,
): { exchange?: OperationExchange; error?: string } {
  const currency = input.currency.trim().toUpperCase()
  if (currency === baseCurrency) return {}
  if (!isCurrencyCode(currency)) return { error: 'Elige una moneda válida.' }
  const rate = roundUnitPrice(parseDecimal(input.exchangeRate ?? '') || 0)
  if (!Number.isFinite(rate) || rate <= 0) {
    return { error: `Escribe el cambio de ${currency} a ${baseCurrency}.` }
  }
  return { exchange: { currency, rate, shownIn: input.shownIn ?? 'base' } }
}
