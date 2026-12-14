import type { Category } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import {
  publishCreatedEntity,
  publishEntityPatch,
  publishEntityRemove,
  publishEntityUpdate,
  type EntityWriteAdapter,
} from './entity-write'

/**
 * Category writes as domain intentions (#607, the first entity to fix the
 * pattern the epic's daughters follow). Each intention is addressed by the
 * category's own id — fixed when the user accepts the change — and its
 * command is rebuilt from the live state in the store, never from a stale
 * before/after snapshot or a name lookup: renaming is one `update` of the
 * same row, so everything referencing the id keeps hanging off it. The
 * shared publish mechanics live in `entity-write.ts`; this module is the
 * category adapter.
 */

const categoryAdapter = (buildData: EntityWriteAdapter<Category>['buildData']) => ({
  entityType: 'category' as const,
  collection: (state: { categories: readonly Category[] }) => state.categories,
  buildData,
})

/** Publishes the creation of a category already in the live state, under its minted id. */
export async function publishCategoryCreate(category: Category): Promise<boolean> {
  return publishCreatedEntity('category', category.id, {
    name: category.name,
    kind: category.kind,
    sortOrder: category.sortOrder,
    emoji: category.emoji ?? null,
  })
}

/** Publishes the live name of the category with this id. */
export async function publishCategoryRename(id: string): Promise<boolean> {
  return publishEntityUpdate(
    categoryAdapter(async (category) => ({ name: category.name })),
    id,
  )
}

/** Publishes the emoji override of the category with this id (`null` resets it). */
export async function publishCategoryEmoji(id: string, emoji: string | null): Promise<boolean> {
  return publishEntityPatch('category', id, { emoji })
}

/** Publishes the removal of the category with this id. */
export async function publishCategoryRemove(id: string): Promise<boolean> {
  return publishEntityRemove('category', id)
}

/**
 * Publishes a reorder as one intention: the sortOrder updates of the
 * categories whose position actually changed (against the orders captured
 * before the move), in the new order — not one upsert per row deduced from
 * comparing name lists. Returns whether every changed row queued.
 */
export async function publishCategoryOrder(
  previousSortOrders: ReadonlyMap<string, number>,
): Promise<boolean> {
  const ordered = [...useFinancialStateStore().state.categories].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
  )
  let queued = true
  for (const category of ordered) {
    if (previousSortOrders.get(category.id) === category.sortOrder) continue
    queued = (await publishEntityPatch('category', category.id, { sortOrder: category.sortOrder })) && queued
  }
  return queued
}
