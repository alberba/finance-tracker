import { createSectionRequest } from './section-request'

/** An instrument to give a price source to in Configuración › Activos, in the row of an account. */
export interface PriceSourceTarget {
  accountId: string
  instrumentId: string
}

const target = createSectionRequest<PriceSourceTarget>()

export function usePriceSourceRequest() {
  return target
}
