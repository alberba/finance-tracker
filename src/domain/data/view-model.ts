import { accountNameOf } from '../../lib/accounts'
import { categoryNameOf } from '../../lib/categories'
import { toCanonicalDecimal } from '../../lib/money'
import type { InvestmentSide, State, Transaction, TransactionType } from '../../scripts/types'

const CSV_HEADER = [
  'Fecha',
  'Mes',
  'Tipo',
  'Cuenta',
  'Cuenta de destino',
  'Categoría',
  'Descripción',
  'Importe',
  'Hora',
  'Símbolo',
  'Operación',
  'Precio',
  'Títulos',
  'Comisión',
  'Moneda',
  'Declarado',
  'Moneda del precio',
  'Tipo de cambio',
] as const

const TYPE_NAME: Record<TransactionType, string> = {
  income: 'Ingreso',
  expense: 'Gasto',
  saving: 'Ahorro',
  investment: 'Inversión',
}

const SIDE_NAME: Record<InvestmentSide, string> = {
  buy: 'Compra',
  sell: 'Venta',
  opening: 'Apertura',
}

type CsvField = string | number | undefined

/** Makes a spreadsheet read a Unicode file as such, so the accents survive. */
const BOM = '\uFEFF'

/** A number with its decimal comma; a text that would run as a formula, with the quote that stops it. */
function csvText(field: CsvField): string {
  if (typeof field === 'number') {
    return Number.isFinite(field) ? toCanonicalDecimal(field).replace('.', ',') : ''
  }
  return (field ?? '').replace(/^(?=[=+\-@\t\r])/, "'")
}

export function buildTransactionsCsv(state: State): string {
  return transactionsToCsv(state.transactions, state)
}

/** The CSV of any list of movements, as a spreadsheet in Spanish opens it. */
export function transactionsToCsv(
  transactions: readonly Transaction[],
  { accounts, categories }: Pick<State, 'accounts' | 'categories'>,
): string {
  const rows = transactions.map((item): CsvField[] => [
    item.date,
    item.month,
    TYPE_NAME[item.type],
    accountNameOf(accounts, item.accountId),
    accountNameOf(accounts, item.destinationAccountId),
    categoryNameOf(categories, item.categoryId),
    item.description,
    item.amount,
    item.time,
    item.symbol,
    item.side && SIDE_NAME[item.side],
    item.unitPrice,
    item.units,
    item.fee,
    item.movementCurrency,
    item.declared ? 'Sí' : 'No',
    item.exchange?.currency ?? (item.side ? item.movementCurrency : ''),
    item.exchange?.rate,
  ])

  return (
    BOM +
    [CSV_HEADER as readonly CsvField[], ...rows]
      .map((row) => row.map((field) => `"${csvText(field).replace(/"/g, '""')}"`).join(';'))
      .join('\n')
  )
}
