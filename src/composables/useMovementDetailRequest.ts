import { createSectionRequest } from './section-request'

/** A movement to open in Movimientos (a row of the home's «Movimientos»): its detail panel. */
const detail = createSectionRequest<string>()

export function useMovementDetailRequest() {
  return detail
}
