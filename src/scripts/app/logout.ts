import { wipeAllClientData } from '../../lib/client/wipe'
import { DEMO_USER_ID } from '../../lib/client/demo-source'
import { sendRequest } from '../../lib/client/http'
import { runClientHttp, runDetachedEffect } from '../../lib/client/runtime'
import { pinia } from '../../stores/pinia'
import { useSyncStore } from '../../stores/sync'

/** What the session lookup told about who is signed in; null when it failed. */
export interface LogoutSession {
  user?: { id?: string | null } | null
}

/** Past this the server is taken as not answering. */
const ANSWER_LIMIT_MS = 5_000

/** Why the session is still open, to tell the person. */
class LogoutError extends Error {}

const OFFLINE = 'No se puede cerrar sesión sin conexión.'
const NO_ANSWER = 'No se ha podido cerrar sesión: el servidor no responde.'
const NOT_CONFIRMED = 'El servidor no ha confirmado el cierre de sesión. Inténtalo de nuevo.'
const STILL_SENDING = 'Tus cambios aún se están enviando. Inténtalo en un momento.'

export function logoutErrorMessage(error: unknown): string {
  return error instanceof LogoutError
    ? error.message
    : 'No se ha podido cerrar sesión. Inténtalo de nuevo.'
}

/** Rejects with `message` if `work` takes longer than the limit. */
export function withinLimit<A>(work: Promise<A>, message = NO_ANSWER): Promise<A> {
  let timer: ReturnType<typeof setTimeout>
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new LogoutError(message)), ANSWER_LIMIT_MS)
  })
  return Promise.race([work, limit]).finally(() => clearTimeout(timer))
}

/** Only the server can close its session: without it, there is nothing to ask the person. */
async function requireServer(): Promise<void> {
  if (navigator.onLine === false) throw new LogoutError(OFFLINE)
  const response = await withinLimit(runClientHttp(sendRequest('/api/session'))).catch(() => null)
  if (!response || response.status >= 500) throw new LogoutError(NO_ANSWER)
}

/**
 * Sends what waits in the queue while it keeps going down; false if something is left.
 * Rejects while a slow send is still running: its changes are not to be dropped.
 */
async function sendPending(): Promise<boolean> {
  const syncStore = useSyncStore(pinia)
  let left = await syncStore.recountPending()
  for (;;) {
    const before = left
    const slow = await withinLimit(syncStore.prepareLogout(), STILL_SENDING).then(
      () => null,
      (error: unknown) => (error instanceof LogoutError ? error : null),
    )
    left = await syncStore.recountPending()
    if (left === 0) return true
    if (left < before) continue
    if (slow) throw slow
    return false
  }
}

/**
 * Signs the user out and leaves for the login page. Pending changes that
 * cannot be synced first are only dropped if the user agrees; resolves to
 * false then (nothing was done), true once the page is on its way out. Rejects
 * if the server could not close the session: nothing on this device is deleted.
 * Shared by the sidebar menu and the account block of Configuración.
 */
export async function logOut(session: LogoutSession | null): Promise<boolean> {
  const syncStore = useSyncStore(pinia)
  if (syncStore.userId && syncStore.userId !== DEMO_USER_ID) {
    await requireServer()
    if (!(await sendPending())) {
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
  await requireAuthenticationResult(await withinLimit(authentication.signOut(), NOT_CONFIRMED))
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
