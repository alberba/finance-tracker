import { parseFloatSafe } from '../../lib/number'
import { isInvestmentSide, type InvestmentSide } from '../model'
import { exactProduct, roundMoney, roundUnitPrice } from '../../lib/money'

export interface InvestmentDraftInput {
  side: InvestmentSide
  symbol: string
  units: number
  unitPrice: number
  fee: number
  /** The currency of the price and the fee: a fee in yen has no decimals. */
  currency?: string
  /** What one unit of the price's currency is worth in the amount's (#694); 1 when it is the same. */
  exchangeRate?: number
  /** The currency of the amount; without it, the one of the price. */
  amountCurrency?: string
}

export interface InvestmentComputedFields {
  normalizedSymbol: string
  normalizedUnits: number
  normalizedUnitPrice: number
  normalizedFee: number
  /** In the movement's currency; the price and the fee keep their own. */
  signedAmount: number
  description: string
}

export function computeInvestmentMovement(input: InvestmentDraftInput): InvestmentComputedFields {
  const normalizedSymbol = normalizeInvestmentSymbol(input.symbol)
  const normalizedUnits = normalizeNonNegative(input.units, 8)
  const normalizedUnitPrice = normalizeNonNegativeUnitPrice(input.unitPrice)
  const currency = input.currency ?? 'EUR'
  const normalizedFee = Math.max(0, roundMoney(parseFloatSafe(input.fee, 0), currency))
  const ownAmount = exactProduct(normalizedUnits, normalizedUnitPrice).plus(
    input.side === 'sell' ? -normalizedFee : normalizedFee,
  )
  const grossAmount = roundMoney(
    exactProduct(ownAmount, input.exchangeRate ?? 1),
    input.amountCurrency ?? currency,
  )
  // Apertura (#622): títulos ya tenidos —coste en el precio, ni un euro sale.
  const signedAmount =
    input.side === 'opening' ? 0 : input.side === 'sell' ? -grossAmount : grossAmount

  return {
    normalizedSymbol,
    normalizedUnits,
    normalizedUnitPrice,
    normalizedFee,
    signedAmount,
    description: buildInvestmentDescription(input.side, normalizedUnits, normalizedSymbol),
  }
}

/** Apertura: títulos y precio de coste; el resto exige precio e importe. */
export function isValidInvestmentOperation(
  side: InvestmentSide,
  computed: InvestmentComputedFields,
): boolean {
  return (
    computed.normalizedUnits > 0 &&
    (side === 'opening'
      ? computed.normalizedUnitPrice >= 0
      : computed.normalizedUnitPrice > 0 && computed.signedAmount !== 0)
  )
}

export function normalizeInvestmentSide(value: unknown): InvestmentSide {
  const candidate = String(value || '').trim()
  if (isInvestmentSide(candidate)) {
    return candidate
  }
  return 'buy'
}

export function normalizeInvestmentSymbol(value: unknown): string {
  return String(value || '')
    .trim()
    .toUpperCase()
}

export function buildInvestmentDescription(
  side: InvestmentSide,
  units: number,
  symbol: string,
): string {
  const action = side === 'sell' ? 'Venta' : side === 'opening' ? 'Apertura' : 'Compra'
  return `${action} ${formatUnits(units)} ${symbol}`.trim()
}

function normalizeNonNegative(value: unknown, decimals: number): number {
  const parsed = roundWithPrecision(parseFloatSafe(value, 0), decimals)
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0
  }
  return parsed
}

function normalizeNonNegativeUnitPrice(value: unknown): number {
  const parsed = parseFloatSafe(value, 0)
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0
  }
  return roundUnitPrice(parsed)
}

function roundWithPrecision(value: number, decimals: number): number {
  const safeDecimals = Math.max(0, Math.min(10, Math.floor(decimals)))
  const factor = 10 ** safeDecimals
  return Math.round((Number(value) || 0) * factor) / factor
}

function formatUnits(value: number): string {
  if (!Number.isFinite(value)) {
    return '0'
  }
  const rounded = roundWithPrecision(value, 8)
  return Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(8).replace(/0+$/, '').replace(/\.$/, '')
}
