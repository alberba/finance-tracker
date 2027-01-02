import type { Component } from 'vue'

import type { ProviderPresentation } from '../../lib/server/integrations/contract'
import type { SettingsPageId } from '../sections/settings/view-model'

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
  /** Its page in Configuración, for a connection that needs more than a panel. */
  page?: SettingsPageId
  /** Opens over Conexiones, if it has no `page`, and over the setup wizard. */
  loadPanel: () => Promise<Component>
  /** Copy for the onboarding «con un servicio» choice. */
  setupText?: string
  dataImport?: ProviderDataImport
}
