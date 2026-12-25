import { formatDayMonth, formatDecimal, formatMoney, formatUnitPrice } from '../../../lib/format'
import { exchangeRateOf, movementAmounts } from '../../../domain/investment/operation-exchange'
import { latestFirst } from '../../../domain/transactions/order'
import { round2 } from '../../../lib/number'
import { providerDisplayName } from '../../providers'
import type { InvestmentSide, Transaction } from '../../../scripts/types'

// The movements of an asset or an instrument as the detail lists them: by year,
// newest first, each as a row already formatted. Shared by both details.

export interface AssetMovementRow {
  id: string
  /** «15 feb». */
  day: string
  side: InvestmentSide | null
  /** «Compra», «Venta», «Apertura» or, for a movement without operation, its description. */
  operation: string
  fee: string
  /** A fee was charged: «Sin comisión» is not worth a line of its own. */
  feeCharged: boolean
  /** «10 × 120,00 €». */
  detail: string
  total: string
  /** Generic provenance badges: «Recurrente» and/or the provider registry name. */
  provenance?: string[]
}

export interface AssetYear {
  year: string
  /** «Comprado 2.200,00 € · Vendido +300,00 €». */
  sum: string
  rows: AssetMovementRow[]
}

export function isOperation(tx: Transaction): boolean {
  return !!tx.side && Number(tx.units) > 0
}

/** Newest first: by date, by time and, without one, the last written. */
export function newestFirst(transactions: readonly Transaction[]): Transaction[] {
  return latestFirst(transactions).sort(
    (a, b) =>
      b.date.localeCompare(a.date) || String(b.time ?? '').localeCompare(String(a.time ?? '')),
  )
}

const OPERATION_NAMES: Record<InvestmentSide, string> = {
  buy: 'Compra',
  sell: 'Venta',
  opening: 'Apertura',
}

/** What the units of an opening cost: it carries no amount, for no money left any account. */
function openingCost(tx: Transaction, currency: string): number {
  const cost = Number(tx.units) * (Number(tx.unitPrice) || 0)
  return round2(currency === tx.exchange?.currency ? cost : cost * exchangeRateOf(tx))
}

function movementRow(tx: Transaction, currency: string): AssetMovementRow {
  const side = isOperation(tx) && tx.side ? tx.side : null
  const operation = side !== null
  const sell = tx.side === 'sell'
  const { main } = movementAmounts(tx, currency)
  const amount = side === 'opening' ? openingCost(tx, main.currency) : Math.abs(main.amount)
  // An older operation in another currency has no exchange, and reads as it always has.
  const priceCurrency = tx.exchange?.currency ?? currency
  const fee = Number(tx.fee) || 0
  const units = Number(tx.units)
  const title = side ? OPERATION_NAMES[side] : tx.description || 'Movimiento'
  const total = `${sell ? '+' : ''}${formatMoney(amount, main.currency)}`
  const day = formatDayMonth(tx.date)
  const provenance = [
    ...(tx.provenance?.recurring ? ['Recurrente'] : []),
    ...(tx.provenance?.provider ? [providerDisplayName(tx.provenance.provider)] : []),
  ]
  return {
    id: tx.id,
    day,
    side,
    operation: title,
    fee: operation
      ? fee > 0
        ? `Comisión ${formatMoney(fee, priceCurrency)}`
        : 'Sin comisión'
      : '',
    feeCharged: operation && fee > 0,
    detail: operation
      ? `${formatDecimal(units)} × ${formatUnitPrice(Number(tx.unitPrice) || 0, priceCurrency)}`
      : '',
    total,
    ...(provenance.length ? { provenance } : {}),
  }
}

function yearSum(movements: readonly Transaction[], currency: string): string {
  let bought = 0
  let sold = 0
  for (const tx of movements) {
    const amount = Math.abs(Number(tx.amount) || 0)
    if (tx.side === 'sell') sold += amount
    else bought += amount
  }
  return [
    bought > 0 ? `Comprado ${formatMoney(round2(bought), currency)}` : '',
    sold > 0 ? `Vendido +${formatMoney(round2(sold), currency)}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function groupByYear(movements: readonly Transaction[], currency: string): AssetYear[] {
  const years: Array<{ year: string; movements: Transaction[] }> = []
  for (const tx of movements) {
    const year = tx.date.slice(0, 4)
    const last = years.at(-1)
    if (last?.year === year) last.movements.push(tx)
    else years.push({ year, movements: [tx] })
  }
  return years.map(({ year, movements: group }) => ({
    year,
    sum: yearSum(group, currency),
    rows: group.map((tx) => movementRow(tx, currency)),
  }))
}
