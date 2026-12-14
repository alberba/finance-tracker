import { categoriesOfKind } from '../../lib/categories'
import type { BudgetType, Category, State } from '../../scripts/types'
import { isSpending } from './movement-types'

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
