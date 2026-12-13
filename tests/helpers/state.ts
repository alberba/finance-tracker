import { createEmptyState } from '../../src/stores/financial-state'
import type { State } from '../../src/scripts/types'

/**
 * Builds a complete State for a test from the fields the case cares about:
 * everything else takes the empty state's defaults, the same starting point
 * the store itself holds before hydration. Entities inside the collections
 * are written whole — there is no completion pass after this helper.
 */
export function makeState(patch: Partial<State> = {}): State {
  return { ...createEmptyState(patch.year), ...patch }
}
