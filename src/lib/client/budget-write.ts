import type { Month } from '../month'
import { publishEntityUpsertByKey, settledId } from './entity-write'

/**
 * Budget writes as a domain intention (#609, following the pattern #607
 * fixed for categories): fixing a cell's amount is addressed by the cell's
 * own natural key — category, year, month — with the year explicit in the
 * intention, so an edit never depends on which year is active when it is
 * published. The category reference settles once, here, waiting for its
 * still-queued create to land in the queue so no cell overtakes it; while
 * it cannot be resolved nothing is published.
 */

/**
 * Publishes every changed month of one category's budget for a year,
 * sequentially. A cell's identity never travels in the update patch —
 * `entityUpdateSchemas.budgetEntry` only declares `amount`/`currency`.
 * Returns whether the category resolved and every cell queued.
 */
export async function publishBudgetCells(
  categoryId: string,
  year: number,
  amounts: ReadonlyMap<Month, number>,
  currency: string,
): Promise<boolean> {
  const settledCategory = await settledId('category', categoryId)
  if (!settledCategory) return false
  let queued = true
  for (const [month, amount] of amounts) {
    const published = await publishEntityUpsertByKey(
      'budgetEntry',
      (entry) =>
        entry.categoryId === settledCategory && entry.year === year && entry.month === month,
      { categoryId: settledCategory, year, month, amount, currency },
      { amount, currency },
    )
    queued = published && queued
  }
  return queued
}
