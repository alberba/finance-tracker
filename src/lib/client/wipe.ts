/**
 * Full client-storage wipe (WP7) — logout must leave nothing recoverable
 * for the identity that just signed out: cached entities, the outbox, and
 * the non-extractable encryption key all live in separate IndexedDB
 * databases, so all three need deleting.
 *
 * The wipe is an `Effect` (ADR-0006): each database deletion is typed, and
 * the sync store runs the whole program at its logout edge.
 */

import { Effect } from 'effect'

import { wipeEncryptionKey } from './crypto'
import { wipeIdbCache } from './idb-cache'
import { wipeOutbox } from './outbox'
import type { ClientStorageError } from './storage'

export const wipeAllClientData = (userId: string): Effect.Effect<void, ClientStorageError> =>
  Effect.gen(function* () {
    yield* wipeIdbCache(userId)
    yield* wipeOutbox(userId)
    yield* wipeEncryptionKey(userId)
  })
