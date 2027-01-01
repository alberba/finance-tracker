import type { ProviderRegistryEntry } from './types'

export const stockEventsProvider: ProviderRegistryEntry = {
  info: {
    id: 'stockevents',
    order: 1,
    name: 'Stock Events',
    initials: 'SE',
    description: 'Envía tu inversión y tu efectivo.',
    action: 'Ajustes y sincronización',
  },
  page: 'stock-events',
  loadPanel: () => import('../onboarding/steps/SetupStockEvents.vue'),
  setupText: 'Sincroniza tus movimientos de inversión con tus listas de seguimiento.',
}
