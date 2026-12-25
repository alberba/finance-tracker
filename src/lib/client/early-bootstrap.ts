/**
 * The bootstrap request the page starts from its `<head>` (`AppShell.astro`),
 * before any of the app's code has downloaded. By the time the sync store needs
 * the answer it is usually here: a device with no local copy no longer waits
 * for the code first and the data after.
 */

import { hasSignedOut } from './signed-out'

export interface EarlyBootstrap {
  userId: string
  /** The `ETag` it sent; its answer only means something to that very copy. */
  etag: string | null
  startedAt: number
  response: Promise<Response | null>
}

declare global {
  interface Window {
    __financeBootstrap?: EarlyBootstrap
  }
}

/** Where the page reads, synchronously, the `ETag` of the copy this device holds. */
const NOTE_PREFIX = 'finance-bootstrap:'

/** Past this, a request that has waited for its reader is no longer news. */
const MAX_AGE_MS = 15_000

/**
 * The early answer, once, if it was asked for this user and this copy. `null`
 * means asking again: there was none, it is old or it did not get through.
 */
export async function takeEarlyBootstrap(
  userId: string | null,
  etag: string | null,
): Promise<Response | null> {
  if (typeof window === 'undefined') return null
  const early = window.__financeBootstrap
  delete window.__financeBootstrap
  if (!early || early.userId !== userId || early.etag !== etag) return null
  if (performance.now() - early.startedAt > MAX_AGE_MS) return null
  return early.response
}

/** Notes the `ETag` of the stored copy for the next page; `null` when it no longer has one. */
export function noteBootstrapEtag(userId: string | null, etag: string | null): void {
  if (!userId) return
  try {
    if (etag && !hasSignedOut(userId)) localStorage.setItem(NOTE_PREFIX + userId, etag)
    else localStorage.removeItem(NOTE_PREFIX + userId)
  } catch {
    // Storage blocked: the next page asks for everything, as on a first visit.
  }
}
