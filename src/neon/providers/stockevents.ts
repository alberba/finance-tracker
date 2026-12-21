import type { ProviderRegistryEntry } from './types'

export const stockEventsProvider: ProviderRegistryEntry = {
  info: {
    id: 'stockevents',
    order: 1,
    name: 'Stock Events',
    initials: 'SE',
    description: 'Sincroniza movimientos de inversión y efectivo con tus listas de seguimiento.',
    action: 'Ajustes y sincronización',
  },
  loadPanel: () => import('../sections/settings/NeonStockEventsPanel.vue'),
  setupText: 'Sincroniza tus movimientos de inversión con tus listas de seguimiento.',
}
