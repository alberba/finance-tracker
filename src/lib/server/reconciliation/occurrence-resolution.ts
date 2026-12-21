/**
 * Seam for fulfilling a recurring occurrence with a Movement (#662 / #657).
 *
 * The reconciliation service links an external operation to a Movement, then
 * asks this contract to mark the occurrence as fulfilled with that Movement.
 * The default implementation uses the occurrences repository directly and
 * records the `pendingMovement` sync change inside the caller's transaction.
 * When #657's canonical server resolution is integrated, the coordinator can
 * replace this implementation (or pass `fulfillOccurrence` in the service
 * options) as long as it keeps the same contract:
 *
 * - runs inside the caller's database transaction;
 * - is idempotent for the same `(occurrenceId, transactionId)`;
 * - never mutates the Movement (the reconciliation service owns that);
 * - records its own `pendingMovement` change with the final row version when
 *   it changes the occurrence.
 */

import { Effect } from 'effect'
import { type Database, type DatabaseError } from '../../../db/database'
import * as pendingMovementsRepository from '../../../db/repositories/pending-movements'
import type { PendingMovementRow } from '../../../db/repositories/pending-movements'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { recordSyncChange } from '../sync/record-change'

export interface FulfillOccurrenceInput {
  occurrenceId: string
  transactionId: string
}

export interface FulfilledOccurrence {
  occurrence: PendingMovementRow
  /** False when the occurrence already pointed at the same Movement (retry). */
  changed: boolean
  revision?: number
}

export type FulfillOccurrence = (
  userId: string,
  input: FulfillOccurrenceInput,
) => Effect.Effect<FulfilledOccurrence, DatabaseError | RejectedCommandError, Database>

export const fulfillOccurrence: FulfillOccurrence = (userId, input) =>
  Effect.gen(function* () {
    const occurrence = yield* pendingMovementsRepository.get(userId, input.occurrenceId)
    if (!occurrence) {
      return yield* Effect.fail(
        new RejectedCommandError('La ocurrencia indicada no existe o no pertenece al usuario.'),
      )
    }
    if (occurrence.status === 'confirmed') {
      if (occurrence.transactionId === input.transactionId) {
        return { occurrence, changed: false }
      }
      return yield* Effect.fail(
        new RejectedCommandError('La ocurrencia ya está cumplida con otro movimiento.'),
      )
    }
    if (occurrence.status !== 'pending') {
      return yield* Effect.fail(
        new RejectedCommandError('La ocurrencia ya no está disponible para cumplirse.'),
      )
    }
    const updated = yield* pendingMovementsRepository.update(
      userId,
      occurrence.id,
      { status: 'confirmed', transactionId: input.transactionId },
      occurrence.version,
    )
    if (!updated) {
      return yield* Effect.fail(
        new RejectedCommandError('La ocurrencia cambió mientras se conciliaba.'),
      )
    }
    const revision = yield* recordSyncChange(userId, {
      entityType: 'pendingMovement',
      entityId: updated.id,
      changeType: 'update',
      payload: updated,
    })
    return { occurrence: updated, changed: true, revision }
  })
