import { createSectionRequest } from './section-request'

/** A few movements to see alone in Movimientos, and what they are («2 compras sin títulos»). */
export interface MovementSet {
  ids: readonly string[]
  label: string
}

const set = createSectionRequest<MovementSet>()

export function useMovementSetRequest() {
  return set
}
