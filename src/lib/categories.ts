import type { BudgetType, Category } from '../scripts/types'

/**
 * Derived readings of the category collection (#607, the pattern every
 * entity daughter follows): the store keeps categories by the server's id,
 * and "the categories of a type", "the name of this category" and friends
 * are computed from that one list — never stored as parallel name lists.
 * A reference whose category is gone (deleted) reads as «Sin categoría».
 */

export const NO_CATEGORY_NAME = 'Sin categoría'

/** The categories of one kind, in their stored order. */
export function categoriesOfKind(
  categories: readonly Category[] | undefined,
  kind: BudgetType,
): Category[] {
  return (categories ?? [])
    .filter((category) => category.kind === kind)
    .toSorted((a, b) => a.sortOrder - b.sortOrder)
}

/** The names of one kind, in order: the derived list the pickers display. */
export function categoryNamesOfKind(categories: readonly Category[], kind: BudgetType): string[] {
  return categoriesOfKind(categories, kind).map((category) => category.name)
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

export function categoryIndex(categories: readonly Category[]): Map<string, Category> {
  return new Map(categories.map((category) => [category.id, category]))
}
