import type { SyncStatus } from '../stores/sync'

export type SyncDot = 'ok' | 'pending' | 'idle'

export interface SyncView {
  /** «Sincronizado», «Sin conexión»… */
  label: string
  /** «(2 pendientes) · hace 12 s» */
  meta: string
  /** «Sin conexión (2 pendientes)» */
  text: string
  /** «hace 12 s»; null before the first check. */
  since: string | null
  dot: SyncDot
  /** The label of the «Sincronizar ahora» button. */
  button: string
  /** False while it syncs, offline or in the demo, which has nothing to sync with. */
  canSync: boolean
}

export interface SyncInput {
  demo: boolean
  online: boolean
  status: SyncStatus
  /** A saved change could not be completed and waits for the person. */
  failed: boolean
  pendingCount: number
  lastCheckedAt: number | null
  now: number
}

/** «hace 12 s», «hace 3 min», «hace 2 h»; null before the first check. */
function sinceLabel(at: number | null, now: number): string | null {
  if (at === null) return null
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return `hace ${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `hace ${minutes} min`
  return `hace ${Math.round(minutes / 60)} h`
}

/** A cycle can start when there is a connection and none is running. */
export function canSyncNow(online: boolean, status: SyncStatus): boolean {
  return online && status !== 'syncing'
}

function pendingLabel(pendingCount: number): string {
  return pendingCount === 1 ? '1 pendiente' : `${pendingCount} pendientes`
}

export const DEMO_SYNC_LABEL = 'Sin sincronización'

/** The one wording of the sync state: Datos, the user menu and «Más» all read it here. */
export function syncView(input: SyncInput): SyncView {
  const { demo, online, status, pendingCount } = input
  const failed = status === 'error' || input.failed
  if (demo) {
    return {
      label: DEMO_SYNC_LABEL,
      meta: 'Solo en este navegador',
      text: DEMO_SYNC_LABEL,
      since: null,
      dot: 'idle',
      button: 'Sincronizar ahora',
      canSync: false,
    }
  }
  const since = sinceLabel(input.lastCheckedAt, input.now)
  const pending = pendingCount > 0 ? `(${pendingLabel(pendingCount)})` : null
  const meta = [pending, since].filter(Boolean).join(' · ')
  const syncing = status === 'syncing'
  const label = !online
    ? 'Sin conexión'
    : syncing
      ? 'Sincronizando…'
      : failed
        ? 'No se pudo sincronizar'
        : pendingCount > 0
          ? 'Pendiente de enviar'
          : 'Sincronizado'
  return {
    label,
    meta,
    text: pending ? `${label} ${pending}` : label,
    since,
    dot: !online || syncing ? 'idle' : pendingCount > 0 || failed ? 'pending' : 'ok',
    button: syncing ? 'Sincronizando…' : 'Sincronizar ahora',
    canSync: canSyncNow(online, status),
  }
}
