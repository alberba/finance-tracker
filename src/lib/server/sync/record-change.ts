/**
 * The one server-side emitter of sync revisions and `sync_changes` rows.
 *
 * Both sync commands (`apply-command.ts`) and integration writes (provider
 * import, correction and instrument link) go through `recordSyncChange(s)`. The
 * caller must pass the final entity as stored, including the version returned
 * by the write (or read inside the same transaction), never a version computed
 * before writing: `/api/changes` clients drop an older row version. The call
 * belongs inside the same transaction as the entity write, so a concurrent
 * command cannot leave the change log out of step with the stored row.
 */

import { Effect } from 'effect'
import { Database, DatabaseError } from '../../../db/database'
import * as auditEventsRepository from '../../../db/repositories/audit-events'
import * as syncRepository from '../../../db/repositories/sync'
import type { SyncEntityType } from './command-schemas'

export type SyncChangeEntityType = SyncEntityType | 'userSettings' | 'reset'
export type SyncChangeType = 'create' | 'update' | 'remove' | 'upsert'

export interface RecordSyncChangeInput {
  entityType: SyncChangeEntityType
  entityId: string
  changeType: SyncChangeType
  /** Final published entity; omit it for changes without a payload (`reset`). */
  payload?: unknown
  /** Also appends the generic `sync.<changeType>` audit row (sync commands do). */
  audit?: boolean
}

export function recordSyncChange(
  userId: string,
  input: RecordSyncChangeInput,
): Effect.Effect<number, DatabaseError, Database> {
  return recordSyncChanges(userId, [input])
}

/** Bumps the revision once and records every change one write made under it. */
export function recordSyncChanges(
  userId: string,
  inputs: readonly RecordSyncChangeInput[],
): Effect.Effect<number, DatabaseError, Database> {
  return Effect.gen(function* () {
    const { revision } = yield* syncRepository.bumpRevision(userId)
    for (const input of inputs) {
      yield* syncRepository.createChange(userId, {
        revision,
        entityType: input.entityType,
        entityId: input.entityId,
        changeType: input.changeType,
        payload: input.payload === undefined ? null : JSON.stringify(input.payload),
      })
      if (input.audit) {
        yield* auditEventsRepository.create(userId, {
          eventType: `sync.${input.changeType}`,
          entityType: input.entityType,
          entityId: input.entityId,
          metadata: null,
        })
      }
    }
    return revision
  })
}
