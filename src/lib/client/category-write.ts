import { Effect } from 'effect'

import type { BudgetType, Category } from '../../domain/model'
import { useFinancialStateStore } from '../../stores/financial-state'
import { categoriesOfKind, categoryNamed } from '../../domain/categories/categories'
import { syncCreate, syncRemove, syncUpdate, type IntentionError } from './command-mapping'
import { newId } from '../ids'
import type { ClientRuntimeServices } from './runtime'

/**
 * Category writes as domain intentions (#607, the first entity to fix the
 * pattern the epic's daughters follow). Each intention is addressed by the
 * category's own id — fixed when the user accepts the change — and its
 * command is rebuilt from the live state in the store, never from a stale
 * before/after snapshot or a name lookup: renaming is one `update` of the
 * same row, so everything referencing the id keeps hanging off it.
 *
 * Intentions return effects (#625); the store action that accepted the
 * change runs them and shows a typed failure. They succeed with false when the
 * change could not be queued.
 */

/**
 * The category of `kind` with that name, or a new one at the end of its list. The caller shows and
 * publishes the new one, each in its own order.
 */
export function reuseOrCreateCategory(
  categories: readonly Category[],
  kind: BudgetType,
  name: string,
): { category: Category; isNew: boolean } {
  const existing = categoryNamed(categories, kind, name)
  if (existing) return { category: existing, isNew: false }
  const sortOrder = categoriesOfKind(categories, kind).length
  return { category: { id: newId(), kind, name: name.trim(), sortOrder }, isNew: true }
}

/** Publishes the creation of a category already in the live state, under its minted id. */
export function publishCategoryCreate(
  category: Category,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return syncCreate('category', category.id, {
    name: category.name,
    kind: category.kind,
    sortOrder: category.sortOrder,
    emoji: category.emoji ?? null,
  })
}

/** Publishes the live name of the category with this id. */
export function publishCategoryRename(
  id: string,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const category = liveCategory(id)
    if (!category) return true
    return yield* syncUpdate('category', id, { name: category.name }, category.version)
  })
}

/** Publishes the emoji override of the category with this id (`null` resets it). */
export function publishCategoryEmoji(
  id: string,
  emoji: string | null,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const category = liveCategory(id)
    return yield* syncUpdate('category', id, { emoji }, category?.version)
  })
}

/**
 * Publishes the removal of the category with this id. `version` is the one
 * the caller saw before removing it from the State (#624).
 */
export function publishCategoryRemove(
  id: string,
  version?: number,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    return yield* syncRemove('category', id, version)
  })
}

/**
 * Publishes a reorder as one intention: the sortOrder updates of the
 * categories whose position actually changed (against the orders captured
 * before the move), in the new order — not one upsert per row deduced from
 * comparing name lists.
 */
export function publishCategoryOrder(
  previousSortOrders: ReadonlyMap<string, number>,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const ordered = [...useFinancialStateStore().state.categories].sort(
      (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
    )
    let queued = true
    for (const category of ordered) {
      if (previousSortOrders.get(category.id) === category.sortOrder) continue
      const moved = yield* syncUpdate(
        'category',
        category.id,
        { sortOrder: category.sortOrder },
        category.version,
      )
      queued &&= moved
    }
    return queued
  })
}

function liveCategory(id: string): Category | null {
  return useFinancialStateStore().state.categories.find((category) => category.id === id) ?? null
}
