/**
 * Full client-storage wipe — logout must leave nothing recoverable
 * for the identity that just signed out: cached entities, the outbox, and
 * the non-extractable encryption key all live in separate IndexedDB
 * databases, so all three need deleting, plus the market data and the `ETag`
 * remembered in `localStorage`.
 *
 * The wipe is an `Effect` (ADR-0006): each database deletion is typed, and
 * the sync store runs the whole program at its logout edge.
 */

import { Effect } from 'effect'

import { wipeEncryptionKey } from './crypto'
import { wipeIdbCache } from './idb-cache'
import { noteBootstrapEtag } from './early-bootstrap'
import { forgetMarket } from './market-memory'
import { wipeOutbox } from './outbox'
import type { ClientStorageError } from './storage'

export const wipeAllClientData = (userId: string): Effect.Effect<void, ClientStorageError> =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      forgetMarket(userId)
      noteBootstrapEtag(userId, null)
    })
    // One database that cannot be deleted must not keep the others.
    const outcomes = yield* Effect.all([
      Effect.exit(wipeIdbCache(userId)),
      Effect.exit(wipeOutbox(userId)),
      Effect.exit(wipeEncryptionKey(userId)),
    ])
    for (const outcome of outcomes) yield* outcome
  })
