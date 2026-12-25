import { Effect } from 'effect'

import type { Month } from '../month'
import type { BudgetCell } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  awaitQueuedCreate,
  syncUpsertAllByKey,
  syncUpsertByKey,
  type IntentionError,
} from './command-mapping'
import type { ClientRuntimeServices } from './runtime'

/**
 * Budget writes as a domain intention (#609, following the pattern #607
 * fixed for categories): fixing a cell's amount is addressed by the cell's
 * own natural key — category, year, month — with the year explicit in the
 * intention, so an edit never depends on which year is active when it is
 * published. The category is referenced by its own id (#624); a category
 * create still landing in this tab's queue is awaited so the cell does not
 * overtake it. An already-synced cell is found in the `State` by its key
 * and edited by its row id and seen version.
 *
 * The intention returns an effect (#625); the store action runs it.
 */

/** The row of a cell the server already has, as the `State` carries it. */
function syncedCell(
  categoryId: string,
  year: number,
  month: Month,
): { id: string; version: number } | null {
  const cell = useFinancialStateStore().state.budgetCells.find(
    (entry) => entry.categoryId === categoryId && entry.year === year && entry.month === month,
  )
  return cell?.id !== undefined && typeof cell.version === 'number'
    ? { id: cell.id, version: cell.version }
    : null
}

/**
 * Upserts one budget cell; false when it was not queued. Its identity never travels in the update patch —
 * `entityUpdateSchemas.budgetEntry` only declares `amount`/`currency`.
 */
export function publishBudgetCellSet(
  categoryId: string,
  year: number,
  month: Month,
  amount: number,
  currency: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    yield* awaitQueuedCreate('category', categoryId)
    return yield* syncUpsertByKey(
      'budgetEntry',
      syncedCell(categoryId, year, month),
      (entry) => entry.categoryId === categoryId && entry.year === year && entry.month === month,
      { categoryId, year, month, amount, currency },
      { amount, currency },
    )
  })
}

/**
 * Upserts several budget cells, all in the queue or none (then false): closing the app halfway never leaves part
 * of a plan. With `onlyIfMissing`, a new cell that another device already created keeps its amount.
 */
export function publishBudgetCells(
  cells: readonly BudgetCell[],
  currency: string,
  { onlyIfMissing = false }: { onlyIfMissing?: boolean } = {},
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    for (const categoryId of new Set(cells.map((cell) => cell.categoryId))) {
      yield* awaitQueuedCreate('category', categoryId)
    }
    return yield* syncUpsertAllByKey(
      'budgetEntry',
      cells.map(({ categoryId, year, month, amount }) => ({
        existing: syncedCell(categoryId, year, month),
        data: { categoryId, year, month, amount, currency },
        updateData: { amount, currency },
      })),
      onlyIfMissing,
    )
  })
}
