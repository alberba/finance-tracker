/**
 * El demo como segundo adapter del seam de sincronización (#606).
 *
 * Arranca de un bootstrap de ejemplo versionado (`src/data/demo-bootstrap.json`)
 * y sus cambios son comandos en la cola de IndexedDB del usuario `demo`, que
 * nunca se envía al servidor: el almacén de sincronización los aplica sobre
 * el bootstrap con el modelo de lectura, igual que una cuenta real.
 *
 * Los flujos de intenciones durables (confirmaciones recurrentes, vínculos,
 * configuración de instrumentos) siguen en memoria en el demo, como hasta
 * ahora: dependen de confirmaciones del servidor que aquí nunca llegan.
 */

import { isDemoMode } from '../../scripts/demo-mode'

/** Identidad local de la cola y la caché del demo en IndexedDB. */
export const DEMO_USER_ID = 'demo'

/**
 * True en modo demo. Lo usan los flujos que en el demo no tienen servidor
 * (intenciones durables, mercado): quedan en memoria del navegador. Los
 * ajustes de UI (layout, agrupación, tema) no: viajan por la cola local.
 */
export function isReadOnlyDemoActive(): boolean {
  return isDemoMode()
}
