import { wipeAllClientData } from '../../lib/client/wipe'
import { runDetachedEffect } from '../../lib/client/runtime'
import { pinia } from '../../stores/pinia'
import { useSyncStore } from '../../stores/sync'

/** What the session lookup told about who is signed in; null when it failed. */
export interface LogoutSession {
  user?: { id?: string | null } | null
}

/**
 * Signs the user out and leaves for the login page. Pending changes that
 * cannot be synced first are only dropped if the user agrees; resolves to
 * false then (nothing was done), true once the page is on its way out.
 * Shared by the sidebar menu and the account block of Configuración.
 */
export async function logOut(session: LogoutSession | null): Promise<boolean> {
  const syncStore = useSyncStore(pinia)
  if (syncStore.userId) {
    try {
      await syncStore.prepareLogout()
    } catch {
      const discardPending = window.confirm(
        'Hay cambios pendientes que no se pudieron sincronizar. ¿Descartarlos definitivamente y cerrar sesión?',
      )
      if (!discardPending) return false
    }
  }
  // The auth client (better-auth + passkey) is only needed to sign out;
  // loading it with the startup shell made every page pay for it.
  const { authentication, requireAuthenticationResult } =
    await import('../../lib/client/authentication')
  await requireAuthenticationResult(await authentication.signOut())
  // The session is already closed: a local database that cannot be deleted
  // must not leave the user on a page that no longer works.
  try {
    if (syncStore.userId) await syncStore.logout({ discardPending: true })
    else if (session?.user?.id) await runDetachedEffect(wipeAllClientData(session.user.id))
  } catch (error) {
    console.error('No se pudieron borrar todos los datos de este dispositivo.', error)
  }
  window.location.href = '/login'
  return true
}
