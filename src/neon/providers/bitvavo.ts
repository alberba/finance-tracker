import { BITVAVO_PROVIDER_PRESENTATION } from '../../lib/bitvavo/provider'
import type { ProviderRegistryEntry } from './types'

export const bitvavoProvider: ProviderRegistryEntry = {
  info: { id: 'bitvavo', order: 2, ...BITVAVO_PROVIDER_PRESENTATION },
  loadPanel: () => import('../sections/settings/NeonBitvavoPanel.vue'),
  setupText: 'Importa el historial de compras y ventas en euros.',
  dataImport: {
    description: 'Compras y ventas de tu cuenta, con clave de solo lectura.',
    icon: 'M3 17l6-6 4 4 8-8M15 7h6v6',
    load: () => import('../sections/data/NeonDataBitvavo.vue'),
  },
}
