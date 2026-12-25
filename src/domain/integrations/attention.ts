import type { Transaction } from '../../scripts/types'
import { possibleTwins, type PossibleTwin } from '../reconciliation/imported-twin'
import type { IntegrationConnection, ProviderOperation } from '../../lib/integration-types'

/** What a provider's connection needs from the person. */
export interface ConnectionAttention {
  provider: string
  /** The provider refused the key: nothing arrives until there is another. */
  keyRejected: boolean
  /** What waits in Conciliación: operations to review and movements that may be twice. */
  reviews: number
  twins: PossibleTwin[]
}

/** The providers with something to attend to, whatever the provider; empty when all is in order. */
export function connectionsToAttend(
  connections: readonly Pick<
    IntegrationConnection,
    'id' | 'provider' | 'accountId' | 'needsAttention'
  >[],
  operations: readonly Pick<ProviderOperation, 'connectionId' | 'compatibility'>[],
  movements: readonly Transaction[],
): ConnectionAttention[] {
  const connectionOf = new Map(
    movements.map(({ id, provenance }) => [id, provenance?.connectionId]),
  )
  const possible = possibleTwins(movements)
  return connections
    .map(({ id, provider, accountId, needsAttention }) => {
      // A disconnected one keeps its movements, but asks nothing.
      const twins = accountId
        ? possible.filter(({ importedId }) => connectionOf.get(importedId) === id)
        : []
      const pending = operations.filter(
        ({ connectionId, compatibility }) =>
          connectionId === id && compatibility === 'pending_review',
      )
      return {
        provider,
        keyRejected: needsAttention,
        reviews: pending.length + twins.length,
        twins,
      }
    })
    .filter(({ keyRejected, reviews }) => keyRejected || reviews > 0)
}
