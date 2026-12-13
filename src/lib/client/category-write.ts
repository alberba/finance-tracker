import type { Category } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { resolveEntityId, syncCreate, syncRemove, syncUpdate } from './command-mapping'

/**
 * Category writes as domain intentions (#607, the first entity to fix the
 * pattern the epic's daughters follow). Each intention is addressed by the
 * category's own id — fixed when the user accepts the change — and its
 * command is rebuilt from the live state in the store, never from a stale
 * before/after snapshot or a name lookup: renaming is one `update` of the
 * same row, so everything referencing the id keeps hanging off it.
 */

/** Publishes the creation of a category already in the live state, under its minted id. */
export async function publishCategoryCreate(category: Category): Promise<void> {
  await syncCreate('category', category.id, {
    name: category.name,
    kind: category.kind,
    sortOrder: category.sortOrder,
    emoji: category.emoji ?? null,
  })
}

/**
 * The id to reference a category by, waiting for its still-queued create to
 * land in the outbox first: a movement, goal or budget cell that references
 * a just-created category must not overtake its create in the queue (the
 * server would reject the reference). Falls back to the id itself when no
 * create is in flight (already synced, or never published).
 */
export async function settledCategoryId(id: string | null): Promise<string | null> {
  if (!id) return null
  return (await resolveEntityId('category', id)) ?? id
}

/** Publishes the live name of the category with this id. */
export async function publishCategoryRename(id: string): Promise<void> {
  const category = liveCategory(id)
  if (!category) return
  await syncUpdate('category', id, { name: category.name })
}

/** Publishes the emoji override of the category with this id (`null` resets it). */
export async function publishCategoryEmoji(id: string, emoji: string | null): Promise<void> {
  await syncUpdate('category', id, { emoji })
}

/** Publishes the removal of the category with this id. */
export async function publishCategoryRemove(id: string): Promise<void> {
  await syncRemove('category', id)
}

/**
 * Publishes a reorder as one intention: the sortOrder updates of the
 * categories whose position actually changed (against the orders captured
 * before the move), in the new order — not one upsert per row deduced from
 * comparing name lists.
 */
export async function publishCategoryOrder(
  previousSortOrders: ReadonlyMap<string, number>,
): Promise<void> {
  const ordered = [...useFinancialStateStore().state.categories].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
  )
  for (const category of ordered) {
    if (previousSortOrders.get(category.id) === category.sortOrder) continue
    await syncUpdate('category', category.id, { sortOrder: category.sortOrder })
  }
}

function liveCategory(id: string): Category | null {
  return useFinancialStateStore().state.categories.find((category) => category.id === id) ?? null
}
