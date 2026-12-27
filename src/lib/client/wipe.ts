/**
 * Full client-storage wipe — logout must leave nothing recoverable
 * for the identity that just signed out: cached entities, the outbox, and
 * the key database of older builds all live in separate IndexedDB
 * databases, so all three need deleting, plus the market data and the `ETag`
 * remembered in `localStorage`.
 *
 * The wipe is an `Effect` (ADR-0006): each database deletion is typed, and
 * the sync store runs the whole program at its logout edge.
 */

import { Effect } from 'effect'

import { wipeIdbCache } from './idb-cache'
import { noteBootstrapEtag } from './early-bootstrap'
import { forgetMarket } from './market-memory'
import { wipeOutbox } from './outbox'
import { markSignedOut } from './signed-out'
import { deleteStorageDatabase, type ClientStorageError } from './storage'

/** Deletes what `localStorage` remembers of a user who signs out, and lets nothing more in. */
export function closeLocalNotes(userId: string): void {
  markSignedOut(userId)
  forgetMarket(userId)
  noteBootstrapEtag(userId, null)
}

/**
 * Deletes the per-user key database that older builds could create on a device.
 * Nothing writes it any more; logout still deletes it wherever it exists.
 */
export const wipeEncryptionKey = (userId: string): Effect.Effect<void, ClientStorageError> =>
  deleteStorageDatabase(`finance-tracker-keys:${userId}`, {
    failed: 'No se pudo borrar la clave de cifrado.',
    blocked: 'Otra pestaña mantiene abierta la clave IndexedDB.',
  })

export const wipeAllClientData = (userId: string): Effect.Effect<void, ClientStorageError> =>
  Effect.gen(function* () {
    yield* Effect.sync(() => closeLocalNotes(userId))
    // One database that cannot be deleted must not keep the others.
    const outcomes = yield* Effect.all([
      Effect.exit(wipeIdbCache(userId)),
      Effect.exit(wipeOutbox(userId)),
      Effect.exit(wipeEncryptionKey(userId)),
    ])
    for (const outcome of outcomes) yield* outcome
  })
