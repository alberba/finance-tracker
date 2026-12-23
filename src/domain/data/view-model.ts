import { categoryNameOf } from '../../lib/categories'
import type { Category, State, Transaction } from '../../scripts/types'

export interface DataSummaryViewModel {
  totalTransactions: number
  totalSnapshots: number
  totalContributions: number
}

const CSV_HEADER = [
  'id',
  'date',
  'month',
  'type',
  'accountId',
  'category',
  'description',
  'amount',
  'time',
  'symbol',
  'side',
  'unitPrice',
  'units',
  'fee',
  'movementCurrency',
  'declared',
  'priceCurrency',
  'exchangeRate',
] as const

type CsvField = string | number | undefined

export function buildDataSummaryViewModel(state: State): DataSummaryViewModel {
  return {
    totalTransactions: state.transactions.length,
    totalSnapshots: state.wealthSnapshots?.length ?? 0,
    totalContributions: state.contributions.length,
  }
}

export function buildTransactionsCsv(state: State): string {
  return transactionsToCsv(state.transactions, state.categories)
}

/** The CSV of any list of movements, with the header the full export uses. */
export function transactionsToCsv(
  transactions: Transaction[],
  categories: readonly Category[] = [],
): string {
  const rows = transactions.map((item: Transaction) => [
    item.id,
    item.date,
    item.month,
    item.type,
    item.accountId,
    categoryNameOf(categories, item.categoryId),
    item.description,
    item.amount,
    item.time || '',
    item.symbol || '',
    item.side || '',
    Number.isFinite(item.unitPrice) ? item.unitPrice : '',
    Number.isFinite(item.units) ? item.units : '',
    Number.isFinite(item.fee) ? item.fee : '',
    item.movementCurrency || '',
    item.declared ? 'true' : 'false',
    item.exchange?.currency ?? (item.side ? item.movementCurrency : ''),
    item.exchange?.rate ?? '',
  ])

  return [CSV_HEADER as readonly CsvField[], ...rows]
    .map((row) => row.map((field) => `"${String(field ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n')
}
