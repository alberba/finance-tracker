import { currencyCodes } from './currencies'

/** 15 digits drop the binary error of a product: 0.1 × 41.05 is 4.105, not 4.10499…. */
export function round2(value: unknown): number {
  return Math.round(Number((Number(value || 0) * 100).toPrecision(15))) / 100
}

/** Rounds to the 8 decimals a crypto unit carries. */
export function round8(value: number): number {
  return Math.round((Number(value) || 0) * 100_000_000) / 100_000_000
}

/** An amount as the text a field shows to edit it ("64,32"); the inverse of `parseMoneyInput`. */
export function formatDecimalInput(value: number): string {
  return String(round2(value)).replace('.', ',')
}

/** «8,611.86»: commas between thousands and a decimal dot. */
const COMMA_THOUSANDS = /^[-+]?[1-9]\d{0,2}(,\d{3})+\.\d+$/

/** The currency beside an amount, on either side: a symbol ("US$") or a code apart from it ("CHF"). */
const CURRENCY = /^(?:[A-Z]{3}\s|[A-Z]{0,3}\p{Sc})|(?:\s[A-Z]{3}|\s?[A-Z]{0,3}\p{Sc})$/u

/**
 * An amount without the currency it was pasted with: "1.250,00 US$" and "US$ 1.250,00" are
 * "1.250,00", and a currency with no figure is empty ("CHF", not "MIL"). A sign before the
 * currency stays: "−US$ 5" is "−5".
 */
export function withoutCurrency(text: string): string {
  const [, sign, amount] = /^\s*([-−+]?)(.*)$/s.exec(text)!
  const figure = amount.trim()
  if (/^[A-Z]{3}$/.test(figure) && currencyCodes([]).includes(figure)) return sign
  return sign + figure.replace(CURRENCY, '').trim()
}

/**
 * Money typed or pasted in an amount field, a fee included; NaN when it is empty or no number.
 * A dot before groups of three digits marks thousands ("1.250" is 1250); any other dot is a
 * decimal ("12.5", "0.500"). It also takes a pasted "8,611.86" and an amount with its currency, as
 * `formatMoney` writes it ("1.250,00 US$", "1.250,00 CHF") or before it ("US$ 1.250,00").
 * Units and exchange rates go through `parseDecimal`; unit prices, through `parseUnitPrice`.
 */
export function parseMoneyInput(text: string): number {
  let clean = withoutCurrency(String(text)).replace(/[\s€]/g, '').replace('−', '-')
  if (/^[-+]?[1-9]\d{0,2}(\.\d{3})+(,\d*)?$/.test(clean)) clean = clean.replaceAll('.', '')
  else if (COMMA_THOUSANDS.test(clean)) clean = clean.replaceAll(',', '')
  // Dots and a comma in any other order are no number.
  if (!clean.includes('.')) clean = clean.replace(',', '.')
  const value = clean === '' ? NaN : Number(clean)
  return Number.isFinite(value) ? value : NaN
}

/**
 * Units or an exchange rate typed by hand, where a lone dot is always the decimal
 * one ("1.250" is 1.25); NaN when it is no number. Money goes through `parseMoneyInput`.
 */
export function parseDecimal(text: string): number {
  const compact = String(text).replace(/\s/g, '')
  if (COMMA_THOUSANDS.test(compact)) return Number(compact.replaceAll(',', ''))
  const normalized = compact.includes(',') ? compact.replace(/\./g, '').replace(',', '.') : compact
  return normalized === '' ? NaN : Number(normalized)
}

/** A unit price: read as `parseDecimal` does, and pasted with its currency too. */
export function parseUnitPrice(text: string): number {
  return parseDecimal(withoutCurrency(String(text)))
}

export function parseFloatSafe(value: unknown, fallback: number): number {
  const n = parseFloat(String(value ?? '').replace(',', '.'))
  return Number.isFinite(n) ? n : fallback
}
