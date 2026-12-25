import type { IntegrationConnection, ProviderOperation } from '../../lib/integration-types'

/** What a provider's connection needs from the person. */
export interface ConnectionAttention {
  provider: string
  /** The provider refused the key: nothing arrives until there is another. */
  keyRejected: boolean
  /** Operations that wait in Conciliación. */
  reviews: number
}

/** The providers with something to attend to, whatever the provider; empty when all is in order. */
export function connectionsToAttend(
  connections: readonly Pick<IntegrationConnection, 'id' | 'provider' | 'needsAttention'>[],
  operations: readonly Pick<ProviderOperation, 'connectionId' | 'compatibility'>[],
): ConnectionAttention[] {
  return connections
    .map(({ id, provider, needsAttention }) => ({
      provider,
      keyRejected: needsAttention,
      reviews: operations.filter(
        ({ connectionId, compatibility }) =>
          connectionId === id && compatibility === 'pending_review',
      ).length,
    }))
    .filter(({ keyRejected, reviews }) => keyRejected || reviews > 0)
}
