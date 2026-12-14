import { ALL_MONTHS, type Month } from './month'
import type { BudgetCell } from '../scripts/types'

/**
 * Derived readings of the budget cells (#609, following the pattern #607
 * fixed for categories and #608 for accounts): the store keeps every cell
 * by its natural key (categoryId, year, month), and «this year's plan for
 * this category» is computed from that one collection — never stored as a
 * 12-month array. A missing cell reads as 0.
 */

export function budgetCellKey(categoryId: string, year: number, month: Month): string {
  return `${categoryId}:${year}:${month}`
}

/** The planned amount of one cell; 0 when the cell does not exist. */
export function plannedAmount(
  cells: readonly BudgetCell[] | undefined,
  categoryId: string,
  year: number,
  month: Month,
): number {
  const key = budgetCellKey(categoryId, year, month)
  return (
    (cells ?? []).find((cell) => budgetCellKey(cell.categoryId, cell.year, cell.month) === key)
      ?.amount ?? 0
  )
}

/** One year's plan for a category: the twelve months (1-12) as a derived reading. */
export function plannedYear(
  cells: readonly BudgetCell[] | undefined,
  categoryId: string,
  year: number,
): number[] {
  return ALL_MONTHS.map((month) => plannedAmount(cells, categoryId, year, month))
}

/** Every cell of one year, in stored order. */
export function budgetCellsOfYear(
  cells: readonly BudgetCell[] | undefined,
  year: number,
): BudgetCell[] {
  return (cells ?? []).filter((cell) => cell.year === year)
}

/**
 * The cells with this one's amount set: the same cell replaced, or appended when new.
 * A replacement that does not carry the server row's `id`/`version` keeps the
 * ones the cell already had (#624): a local amount edit must not forget which
 * row (and seen version) its sync command addresses.
 */
export function upsertBudgetCell(
  cells: readonly BudgetCell[] | undefined,
  cell: BudgetCell,
): BudgetCell[] {
  const key = budgetCellKey(cell.categoryId, cell.year, cell.month)
  const next = [...(cells ?? [])]
  const index = next.findIndex(
    (existing) => budgetCellKey(existing.categoryId, existing.year, existing.month) === key,
  )
  if (index >= 0) {
    const existing = next[index]
    next[index] = {
      ...cell,
      ...(cell.id === undefined && existing.id !== undefined ? { id: existing.id } : {}),
      ...(cell.version === undefined && existing.version !== undefined
        ? { version: existing.version }
        : {}),
    }
  } else next.push(cell)
  return next
}
