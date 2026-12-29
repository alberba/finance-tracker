import type { InstrumentType, PendingMovement } from '../../scripts/types'
import { exactProduct, roundMoney, roundUnitPrice } from '../../lib/money'
import { addISODays } from '../reconciliation/dates'
import { isTrade } from '../transactions/movement-types'

// A due date of a «Compra recurrente»: everything is known but the units the
// broker bought, and with them the price comes out of the amount.

export function isRecurringPurchase(pending: Pick<PendingMovement, 'type' | 'side'>): boolean {
  return isTrade(pending.type) && pending.side === 'buy'
}

/**
 * The unit price of a purchase, with the fewest decimals that give back its amount: 55 € for
 * 5.863539 units is the 9.38 € the broker shows, not 9.380000712880.
 */
export function purchaseUnitPrice(
  { amount, fee, units }: { amount: number; fee: number; units: number },
  currency: string,
): number | null {
  const cost = roundMoney(amount - fee, currency)
  if (!(units > 0) || !(cost > 0)) return null
  const exact = cost / units
  for (let decimals = 2; decimals < 12; decimals++) {
    const price = Number(exact.toFixed(decimals))
    if (price > 0 && roundMoney(exactProduct(units, price), currency) === cost) return price
  }
  return roundUnitPrice(exact) || null
}

/** The day a plan due on `date` buys: with the market closed on a weekend, the Monday after. */
export function purchaseDay(date: string, instrumentType: InstrumentType | undefined): string {
  if (instrumentType === 'crypto') return date
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
  if (weekday === 6) return addISODays(date, 2)
  return weekday === 0 ? addISODays(date, 1) : date
}

/** Farther than this from the known price, a digit or the comma is probably wrong. */
const UNLIKELY_RATIO = 1.25

export function isUnlikelyPrice(price: number, known: number | null): boolean {
  return known !== null && known > 0 && Math.max(price / known, known / price) > UNLIKELY_RATIO
}
