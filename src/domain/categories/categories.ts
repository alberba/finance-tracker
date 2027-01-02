import type { BudgetType, Category, State } from '../model'
import { isSpending } from '../transactions/movement-types'
import { isSameName } from '../../lib/text'

/**
 * Derived readings of the category collection (#607, the pattern every
 * entity daughter follows): the store keeps categories by the server's id,
 * and "the categories of a type", "the name of this category" and friends
 * are computed from that one list — never stored as parallel name lists.
 * A reference whose category is gone (deleted) reads as «Sin categoría».
 */

const NO_CATEGORY_NAME = 'Sin categoría'

/** The categories of one kind, in their stored order. */
export function categoriesOfKind(
  categories: readonly Category[] | undefined,
  kind: BudgetType,
): Category[] {
  return (categories ?? [])
    .filter((category) => category.kind === kind)
    .toSorted((a, b) => a.sortOrder - b.sortOrder)
}

/** The category of one kind with that name; written exactly so if there are two. */
export function categoryNamed(
  categories: readonly Category[] | undefined,
  kind: BudgetType,
  name: string,
): Category | undefined {
  const named = categoriesOfKind(categories, kind).filter((item) => isSameName(item.name, name))
  return named.find((item) => item.name === name.trim()) ?? named[0]
}

export function categoryById(
  categories: readonly Category[] | undefined,
  id: string | null | undefined,
): Category | null {
  if (!id) return null
  return (categories ?? []).find((category) => category.id === id) ?? null
}

/** The display name of a category reference; «Sin categoría» when there is none. */
export function categoryNameOf(
  categories: readonly Category[],
  id: string | null | undefined,
): string {
  return categoryById(categories, id)?.name ?? NO_CATEGORY_NAME
}

/** The categories of a type: a derived reading of the one collection (#607). */
export function getCategoriesForType(state: State, type: BudgetType): Category[] {
  return categoriesOfKind(state.categories, type)
}

/**
 * Categories for a transaction type. Spending categories are ordered by how
 * often they are used so the most frequent ones surface first in the picker.
 */
export function getOrderedCategoriesForType(state: State, type: BudgetType): Category[] {
  const categories = getCategoriesForType(state, type)
  if (!isSpending(type)) {
    return categories
  }

  const usageByCategoryId = state.transactions.reduce<Record<string, number>>((acc, tx) => {
    if (tx.type !== type || !tx.categoryId) {
      return acc
    }
    acc[tx.categoryId] = (acc[tx.categoryId] || 0) + 1
    return acc
  }, {})

  return categories.toSorted((a, b) => {
    const usageA = usageByCategoryId[a.id] || 0
    const usageB = usageByCategoryId[b.id] || 0
    if (usageA !== usageB) {
      return usageB - usageA
    }
    return a.sortOrder - b.sortOrder
  })
}
