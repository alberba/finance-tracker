import type {
  StockEventsSettings,
  StockEventsSymbolMapping,
  Transaction,
} from '../../scripts/types'
import { priceCurrencyOf } from '../investment/operation-exchange'
import { isTrade } from '../transactions/movement-types'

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

export function findSyncedMapping(
  settings: StockEventsSettings,
  symbol: string | undefined,
): StockEventsSymbolMapping | null {
  if (!settings.enabled || !symbol) {
    return null
  }
  const normalized = symbol.trim().toUpperCase()
  const mapping = settings.symbolMappings.find((item) => item.symbol === normalized)
  return mapping && mapping.sync && mapping.watchlistId ? mapping : null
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

export function buildStockEventsTransactionPayload(
  tx: Transaction,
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
  { before, after }: MovementChange,
  baseCurrency: string,
): boolean {
  const mapping = findSyncedMapping(settings, before.symbol)
  if (!mapping) return false
  const payload = (movement: Transaction) =>
    buildStockEventsTransactionPayload(movement, mapping.watchlistId, baseCurrency)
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
