import type { ProviderInfo, ProviderRegistryEntry } from './types'
import { bitvavoProvider } from './bitvavo'
import { stockEventsProvider } from './stockevents'

export type { ProviderDataImport, ProviderInfo, ProviderRegistryEntry } from './types'

/** Explicit UI provider registry (#664): cards, panels and data origins come from here. */
export const PROVIDERS: readonly ProviderRegistryEntry[] = [
  stockEventsProvider,
  bitvavoProvider,
].sort((left, right) => left.info.order - right.info.order)

export function providerEntry(provider: string): ProviderRegistryEntry | undefined {
  return PROVIDERS.find((entry) => entry.info.id === provider)
}

export function providerInfo(provider: string): ProviderInfo {
  const known = providerEntry(provider)
  if (known) return known.info
  return {
    id: provider,
    order: Number.MAX_SAFE_INTEGER,
    name:
      provider
        .split(/[-_:]/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ') || provider,
    initials: provider.slice(0, 2).toUpperCase() || '?',
    description: '',
    action: '',
  }
}

export function providerDisplayName(provider: string): string {
  return providerInfo(provider).name
}

/** Providers that import records into the app through a server-side adapter. */
export const DATA_IMPORT_PROVIDERS = PROVIDERS.filter(
  (entry): entry is ProviderRegistryEntry & Required<Pick<ProviderRegistryEntry, 'dataImport'>> =>
    Boolean(entry.dataImport),
)
