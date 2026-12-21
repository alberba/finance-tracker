import type { IntegrationConnectionState, ProviderOperation } from '../../../lib/integration-types'
import { formatShortDate, formatStamp, formatTime } from '../../../lib/format'

/** The state of a connection that already imported, in one short phrase. */
export function bitvavoStatus(connection: IntegrationConnectionState): {
  label: string
  alert: boolean
} {
  if (connection.needsAttention) return { label: 'Requiere atención', alert: true }
  switch (connection.lastAttemptStatus) {
    case 'failed':
      return { label: 'Falló el último intento', alert: true }
    case 'warning':
      return { label: 'Sincronizada con omitidas', alert: false }
    case 'success':
      return { label: 'Sincronizada', alert: false }
    case 'attention':
      // The rejected key was replaced; the next sync confirms the new one.
      return { label: 'Clave reemplazada', alert: false }
    default:
      return { label: 'Sin sincronizar', alert: false }
  }
}

/** «26/09, 10:42», or a dash when it never happened. */
export function bitvavoStamp(instant: string | null): string {
  return instant == null ? '—' : formatStamp(instant)
}

/** The four counters of the last correct sync, in a fixed order. */
export function bitvavoCounters(
  connection: IntegrationConnectionState,
): Array<{ label: string; value: number }> {
  const counts = connection.lastCounts ?? {}
  return [
    { label: 'Creadas', value: Number(counts.created ?? 0) },
    { label: 'Actualizadas', value: Number(counts.updated ?? 0) },
    { label: 'Sin cambios', value: Number(counts.unchanged ?? 0) },
    { label: 'Omitidas', value: Number(counts.skipped ?? 0) },
  ]
}

/** «1 ene 2020, 11:00» in the connection's zone, or «Fecha desconocida». */
export function skippedWhen(operation: ProviderOperation, timeZone: string): string {
  if (!operation.executedAt) return 'Fecha desconocida'
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(
    Date.parse(operation.executedAt),
  )
  return `${formatShortDate(date)}, ${formatTime(operation.executedAt, timeZone)}`
}
