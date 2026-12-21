import type { Component } from 'vue'

import type { ProviderPresentation } from '../../lib/server/integrations/contract'

export interface ProviderInfo extends ProviderPresentation {
  id: string
  order: number
}

export interface ProviderDataImport {
  /** Line shown under the provider in the data origin picker. */
  description: string
  icon: string
  load: () => Promise<Component>
}

export interface ProviderRegistryEntry {
  info: ProviderInfo
  loadPanel: () => Promise<Component>
  /** Copy for the onboarding «con un servicio» choice. */
  setupText?: string
  dataImport?: ProviderDataImport
}
