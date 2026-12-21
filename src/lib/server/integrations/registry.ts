/**
 * Explicit provider registry (#660).
 *
 * Provider modules opt in by calling `registerProviderAdapter`; the engine
 * and the generic domain types have no provider branches or implicit
 * registration table. Importing a Provider Adapter does not happen here.
 */

import { Effect } from 'effect'
import {
  eraseProviderAdapter,
  type AnyProviderAdapter,
  type ProviderAdapter,
  type ProviderPresentation,
} from './contract'
import { IntegrationProviderNotFoundError } from './errors'

const adapters = new Map<string, AnyProviderAdapter>()

/** Registers (or replaces) a provider adapter under its declared id. */
export function registerProviderAdapter<Credentials, Settings>(
  adapter: ProviderAdapter<Credentials, Settings>,
): void {
  adapters.set(adapter.id, eraseProviderAdapter(adapter))
}

/** Resolves a registered adapter or fails with a sanitized typed error. */
export function resolveProviderAdapter(
  provider: string,
): Effect.Effect<AnyProviderAdapter, IntegrationProviderNotFoundError> {
  const adapter = adapters.get(provider)
  if (!adapter) {
    return Effect.fail(
      new IntegrationProviderNotFoundError({
        provider,
        message: 'El proveedor de la conexión no está registrado.',
      }),
    )
  }
  return Effect.succeed(adapter)
}

export function hasProviderAdapter(provider: string): boolean {
  return adapters.has(provider)
}

export function listProviderAdapters(): readonly string[] {
  return [...adapters.keys()]
}

export function providerPresentationOf(provider: string): ProviderPresentation | null {
  return adapters.get(provider)?.presentation ?? null
}
