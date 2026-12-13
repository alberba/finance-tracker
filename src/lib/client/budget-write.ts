import type { Month } from '../month'
import { useFinancialStateStore } from '../../stores/financial-state'
import { awaitQueuedCreate, syncUpsertByKey } from './command-mapping'

/**
 * Budget writes as a domain intention (#609, following the pattern #607
 * fixed for categories): fixing a cell's amount is addressed by the cell's
 * own natural key — category, year, month — with the year explicit in the
 * intention, so an edit never depends on which year is active when it is
 * published. The category is referenced by its own id (#624); a category
 * create still landing in this tab's queue is awaited so the cell does not
 * overtake it. An already-synced cell is found in the `State` by its key
 * and edited by its row id and seen version.
 */

/**
 * Upserts one budget cell. Its identity never travels in the update patch —
 * `entityUpdateSchemas.budgetEntry` only declares `amount`/`currency`.
 */
export async function publishBudgetCellSet(
  categoryId: string,
  year: number,
  month: Month,
  amount: number,
  currency: string,
): Promise<void> {
  await awaitQueuedCreate('category', categoryId)
  const cell = useFinancialStateStore().state.budgetCells.find(
    (entry) => entry.categoryId === categoryId && entry.year === year && entry.month === month,
  )
  const existing =
    cell?.id !== undefined && typeof cell.version === 'number'
      ? { id: cell.id, version: cell.version }
      : null
  await syncUpsertByKey(
    'budgetEntry',
    existing,
    (entry) => entry.categoryId === categoryId && entry.year === year && entry.month === month,
    { categoryId, year, month, amount, currency },
    { amount, currency },
  )
}
