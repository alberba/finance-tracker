import type { IntegrationConnectionState, ProviderOperation } from '../../../lib/integration-types'
import { formatShortDate, formatStamp, formatTime } from '../../../lib/format'

/** The state of an imported connection, in one short generic phrase (#664). */
export function connectionStatus(connection: IntegrationConnectionState): {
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
      return { label: connection.imported ? 'Sin sincronizar' : 'Conectada', alert: false }
  }
}

/** «26/09, 10:42», or a dash when it never happened. */
export function connectionStamp(instant: string | null): string {
  return instant == null ? '—' : formatStamp(instant)
}

/** The four counters of the last correct sync, in a fixed order. */
export function connectionCounters(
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

/** The zone stored in a connection's settings, or UTC when absent/invalid. */
export function connectionTimeZone(connection: IntegrationConnectionState): string {
  const zone = connection.settings?.timeZone
  return typeof zone === 'string' && zone ? zone : 'UTC'
}

/** «1 ene 2020, 11:00» in the connection's zone, or «Fecha desconocida». */
export function skippedOperationWhen(operation: ProviderOperation, timeZone: string): string {
  if (!operation.executedAt) return 'Fecha desconocida'
  let date: string
  try {
    date = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(Date.parse(operation.executedAt))
  } catch {
    date = operation.executedAt.slice(0, 10)
  }
  return `${formatShortDate(date)}, ${formatTime(operation.executedAt, timeZone)}`
}

/** «1 creadas, 0 actualizadas, 7 sin cambios y 0 omitidas». */
export function connectionCountsSummary(counts: {
  created: number
  updated: number
  unchanged: number
  skipped: number
}): string {
  return `${counts.created} creadas, ${counts.updated} actualizadas, ${counts.unchanged} sin cambios y ${counts.skipped} omitidas`
}
