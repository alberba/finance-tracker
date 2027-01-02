import type { Instrument, StockEventsSettings, Transaction } from '../../scripts/types'
import { priceCurrencyOf } from '../investment/operation-exchange'
import { isTrade } from '../transactions/movement-types'
import { findSyncedMapping } from './symbol-mapping'

export interface StockEventsTransactionPayload {
  watchlistId: string
  symbol: string
  date: string
  change: number
  price: number
  priceCurrency: string
  feesAmount?: number
  feesCurrency?: string
  notes?: string
  toCash?: boolean
  type: 'buy' | 'sell' | 'DEFAULT'
}

export function resolveStockEventsSymbol(
  symbol: string,
  targetSymbol: string,
  isCrypto: boolean,
): string {
  const local = symbol.trim().toUpperCase()
  const target = targetSymbol.trim().toUpperCase()
  if (isCrypto && (!target || target === local) && !local.endsWith('.CRYPTO')) {
    return `${local}.CRYPTO`
  }
  return target || local
}

/** What of a movement Stock Events is told. */
export type SentMovement = Pick<
  Transaction,
  | 'type'
  | 'date'
  | 'time'
  | 'symbol'
  | 'side'
  | 'units'
  | 'unitPrice'
  | 'fee'
  | 'movementCurrency'
  | 'exchange'
> &
  Partial<Transaction>

export function buildStockEventsTransactionPayload(
  tx: SentMovement,
  watchlistId: string,
  baseCurrency: string,
  targetSymbol = '',
  toCash = false,
  isCrypto = false,
): StockEventsTransactionPayload | null {
  if (!isTrade(tx.type) || !tx.symbol || !watchlistId) {
    return null
  }
  const units = Number(tx.units)
  const price = Number(tx.unitPrice)
  if (!Number.isFinite(units) || units <= 0 || !Number.isFinite(price) || price <= 0) {
    return null
  }
  const side: 'buy' | 'sell' = tx.side === 'sell' ? 'sell' : 'buy'
  const currency = priceCurrencyOf(tx, baseCurrency).slice(0, 3)
  const fee = Number(tx.fee)
  return {
    watchlistId,
    symbol: resolveStockEventsSymbol(tx.symbol, targetSymbol, isCrypto),
    date: buildIsoDate(tx.date, tx.time),
    change: side === 'sell' ? -units : units,
    price,
    priceCurrency: currency,
    ...(Number.isFinite(fee) && fee > 0 ? { feesAmount: fee, feesCurrency: currency } : {}),
    notes: 'Sincronizado desde finance-tracker',
    ...(toCash ? { toCash: true } : {}),
    type: side,
  }
}

/** A movement as it was and as it is now; without `after`, it was deleted. */
export interface MovementChange {
  before: Transaction
  after?: Transaction
}

/** Whether Stock Events may hold the movement and the change touches something it keeps. */
export function changesWhatStockEventsKeeps(
  settings: StockEventsSettings,
  instruments: readonly Instrument[],
  { before, after }: MovementChange,
  baseCurrency: string,
): boolean {
  // Each with its own mapping: the same symbol in another market is another ticker.
  const payload = (movement: Transaction) => {
    const mapping = findSyncedMapping(settings, instruments, movement)
    return (
      mapping &&
      buildStockEventsTransactionPayload(
        movement,
        mapping.watchlistId,
        baseCurrency,
        mapping.targetSymbol,
      )
    )
  }
  const sent = payload(before)
  if (!sent) return false
  const current = after && payload(after)
  return JSON.stringify(sent) !== JSON.stringify(current)
}

function buildIsoDate(date: string, time: string | undefined): string {
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : date.slice(0, 10)
  const safeTime = time && /^\d{2}:\d{2}$/.test(time) ? time : '00:00'
  return `${safeDate}T${safeTime}:00Z`
}
