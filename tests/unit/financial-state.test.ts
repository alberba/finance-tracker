import { describe, expect, it } from 'vitest'

import { createEmptyState } from '../../src/stores/financial-state'

describe('createEmptyState', () => {
  it('mints the starter categories’ ids instead of deriving them from their names', () => {
    const first = createEmptyState(2026)
    const second = createEmptyState(2026)

    for (const state of [first, second]) {
      const ids = state.categories.map((category) => category.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const category of state.categories) {
        expect(category.id).not.toBe(`category-${category.name.toLowerCase()}`)
        expect(category.id).not.toContain(category.name.toLowerCase())
      }
    }
    // Two fresh workspaces can never collide on the global categories PK.
    const secondIds = new Set(second.categories.map((category) => category.id))
    expect(first.categories.map((category) => category.id).some((id) => secondIds.has(id))).toBe(
      false,
    )
  })
})
