/**
 * Records read-only integration entity changes in the per-user sync log
 * (#659). The integration engine and adapters are server-owned writers: they
 * mutate the integration repositories and publish the resulting row here so
 * clients receive provider operations/links through `GET /api/changes` and
 * apply them read-only, exactly like a bootstrap collection.
 */

import { Effect } from 'effect'
import type { Database, DatabaseError } from '../../../db/database'
import * as syncRepository from '../../../db/repositories/sync'
import type { ReadOnlyEntityType } from './command-schemas'

export interface ReadOnlyChangeInput {
  entityType: ReadOnlyEntityType
  entityId: string
  changeType: 'create' | 'update' | 'remove'
  /** Created/updated row as the read model exposes it; ignored on remove. */
  payload?: unknown
}

/** Bumps the user's revision once and appends every change together. */
export function recordReadOnlyChanges(
  userId: string,
  changes: readonly ReadOnlyChangeInput[],
): Effect.Effect<number, DatabaseError, Database> {
  return Effect.gen(function* () {
    if (changes.length === 0) return 0
    const { revision } = yield* syncRepository.bumpRevision(userId)
    yield* syncRepository.bulkInsertChanges(
      userId,
      changes.map((change) => ({
        revision,
        entityType: change.entityType,
        entityId: change.entityId,
        changeType: change.changeType,
        payload:
          change.changeType === 'remove' || change.payload === undefined || change.payload === null
            ? null
            : JSON.stringify(change.payload),
      })),
    )
    return revision
  })
}

export function recordReadOnlyChange(
  userId: string,
  change: ReadOnlyChangeInput,
): Effect.Effect<number, DatabaseError, Database> {
  return recordReadOnlyChanges(userId, [change])
}
