import type { MovementProvenance } from '../../lib/integration-types'

/**
 * Whether a movement's financial fields are governed by an external provider
 * (#661): derived from the generic provenance projected from its movement
 * link, never from a provider-specific field.
 */
export function isProviderGoverned(
  movement: { provenance?: MovementProvenance } | null | undefined,
): boolean {
  return Boolean(movement?.provenance?.provider)
}
