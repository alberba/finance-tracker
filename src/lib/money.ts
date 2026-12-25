/**
 * Canonical money/decimal layer.
 *
 * Purpose: convert between the domain layer's float amounts and the
 * integer-minimal-unit representation used at the storage/API boundary
 * (SQLite `INTEGER` money columns + a separate ISO `currency` column; money is
 * never stored as `REAL`).
 *
 * Scope decision: this module is a *boundary*
 * concern only. `src/domain/**` and `src/lib/finance-core.ts` keep operating
 * on floats internally; conversion to/from minimal units happens only when
 * repositories read from or write to the database. This module does not
 * change any existing call site.
 *
 * Canonical `round2` import path decision (resolves the "three
 * re-export paths" finding): the source of
 * truth is `src/lib/number.ts`. `src/lib/finance-core.ts` and
 * `src/scripts/utils.ts` merely re-export it. New code should import
 * `round2` from `src/lib/number.ts` directly.
 *
 * `round8` (crypto-unit rounding in `src/lib/number.ts`)
 * is a distinct, float-based display concern and is intentionally NOT
 * unified with this integer-minimal-unit layer.
 *
 * Unit prices are not money amounts: they keep sub-cent precision and are
 * stored as normalized decimal TEXT (never `REAL` or a scaled integer), with
 * up to 12 fractional digits. `toUnitPriceDecimal` / `fromUnitPriceDecimal`
 * are that boundary and `roundUnitPrice` normalizes a domain number to it.
 */

import Decimal from 'decimal.js'

/**
 * Number of decimal digits a currency's minor unit represents, keyed by
 * ISO 4217 code (or an internal pseudo-code for crypto assets tracked with
 * higher precision, e.g. "BTC"). Defaults to 2 (the common case) when a
 * currency is not listed here.
 */
const MINOR_UNIT_EXPONENTS: Record<string, number> = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  JPY: 0,
  KWD: 3,
  BTC: 8,
  ETH: 8,
}

const DEFAULT_MINOR_UNIT_EXPONENT = 2

/** Enough digits for any exact product of units, price and exchange rate: it is rounded only once. */
const ExactDecimal = Decimal.clone({ precision: 100 })

/**
 * Returns how many decimal digits the given ISO currency's minor unit has
 * (e.g. 2 for EUR cents, 0 for JPY, 8 for BTC-style high-precision assets).
 */
export function minorUnitExponent(currency: string): number {
  const code = currency.trim().toUpperCase()
  return MINOR_UNIT_EXPONENTS[code] ?? DEFAULT_MINOR_UNIT_EXPONENT
}

/**
 * Converts a decimal amount (as used by the domain layer, e.g. 12.34 EUR)
 * into the integer minimal-unit representation used for storage (e.g. 1234
 * cents). Rounds half-up to the currency's minor-unit exponent.
 *
 * Returns a JS `number`. This is intentional: SQLite `INTEGER` columns
 * and the driver bind plain numbers cleanly for the amounts this app
 * deals with (well within `Number.MAX_SAFE_INTEGER`); introducing `bigint`
 * would spread through the repository/API layer for no practical benefit
 * at this app's scale.
 */
export function toMinorUnits(amount: Decimal.Value, currency: string): number {
  const exponent = minorUnitExponent(currency)
  const minor = new ExactDecimal(amount)
    .times(new ExactDecimal(10).pow(exponent))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
  return minor.toNumber()
}

/**
 * Converts an integer minimal-unit amount (e.g. 1234 cents) back into a
 * decimal amount (e.g. 12.34) for the given ISO currency. This is the
 * inverse of `toMinorUnits`.
 */
export function fromMinorUnits(minor: number, currency: string): number {
  const exponent = minorUnitExponent(currency)
  // Both operands are exact doubles, so the division rounds once, to the same
  // double as the decimal path. It runs for every amount of every read.
  if (Number.isSafeInteger(minor)) return minor / 10 ** exponent
  return new Decimal(minor).dividedBy(new Decimal(10).pow(exponent)).toNumber()
}

/**
 * Rounds an amount as it will be stored, so what the client shows is what the
 * server gives back: half-up on the decimal value and with no decimals in yen.
 * Two at most: the forms and the formatters do not carry a dinar's third one.
 */
export function roundMoney(amount: Decimal.Value, currency: string): number {
  const rounding = minorUnitExponent(currency) > 2 ? 'EUR' : currency
  return fromMinorUnits(toMinorUnits(amount, rounding), rounding)
}

/** A product without the binary error of `*`: 0.15 × 1.5 is 0.225. */
export function exactProduct(left: Decimal.Value, right: Decimal.Value): Decimal {
  return new ExactDecimal(left).times(right)
}

/** Fractional digits kept for a unit price in storage and calculations. */
export const UNIT_PRICE_DECIMALS = 12

function normalizeUnitPriceDecimal(value: number | string): Decimal {
  const decimal = new ExactDecimal(value)
  if (!decimal.isFinite()) {
    throw new RangeError(`Precio unitario no finito: ${String(value)}`)
  }
  return decimal.toDecimalPlaces(UNIT_PRICE_DECIMALS, Decimal.ROUND_HALF_UP)
}

/**
 * A unit price as the normalized decimal TEXT stored in SQLite/D1: plain
 * decimal notation, trailing zeros trimmed and at most 12 fractional digits
 * (`0.00001234`). Never exponent notation or a scaled integer.
 */
export function toUnitPriceDecimal(value: number | string): string {
  const normalized = normalizeUnitPriceDecimal(value)
  return normalized.isZero() ? '0' : normalized.toFixed()
}

/** Parses a stored decimal unit price (or decimal string) as a domain number. */
export function fromUnitPriceDecimal(value: string | number): number {
  return new ExactDecimal(value).toNumber()
}

/** Rounds a unit price to the 12 decimals the app keeps, as the domain number. */
export function roundUnitPrice(value: number | string): number {
  return fromUnitPriceDecimal(toUnitPriceDecimal(value))
}

/**
 * Normalizes an exact decimal value as the canonical TEXT stored for provider
 * records: plain decimal notation (no exponent), trailing zeros trimmed and
 * zero always `'0'`. Preserves the digits given instead of rounding to a
 * fixed scale, unlike unit prices which keep at most 12 decimals (#505).
 */
export function toCanonicalDecimal(value: number | string): string {
  const decimal = new ExactDecimal(value)
  if (!decimal.isFinite()) {
    throw new RangeError(`Decimal no finito: ${String(value)}`)
  }
  return decimal.isZero() ? '0' : decimal.toFixed()
}

/** Whether a string is already a canonical decimal as {@link toCanonicalDecimal} writes it. */
export function isCanonicalDecimal(value: string): boolean {
  return value !== '-0' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
}
