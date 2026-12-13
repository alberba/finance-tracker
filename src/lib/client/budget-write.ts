import type { Month } from '../month'
import { syncUpsertByKey } from './command-mapping'

/**
 * Budget writes as a domain intention (#609, following the pattern #607
 * fixed for categories): fixing a cell's amount is addressed by the cell's
 * own natural key — category, year, month — with the year explicit in the
 * intention, so an edit never depends on which year is active when it is
 * published. The category is referenced by its own id; whoever settles it
 * first (`settledCategoryId`) waits for its still-queued create to land in
 * the queue so the cell does not overtake it.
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
  await syncUpsertByKey(
    'budgetEntry',
    (entry) => entry.categoryId === categoryId && entry.year === year && entry.month === month,
    { categoryId, year, month, amount, currency },
    { amount, currency },
  )
}
