/**
 * Unattended sync of every imported provider connection.
 *
 * A pass walks the connections one by one through the common engine, which
 * keeps the lease, the overlap, the cursor and the reconciliation. Provider
 * modules register their adapters before the first pass; nothing here names one.
 */

import { Cause, Effect } from 'effect'
import { DatabaseError } from '../../../db/database'
import * as repository from '../../../db/repositories/integrations'
import { RejectedCommandError } from '../../../db/repositories/shared'
import type { DataEncryptionEnv } from '../crypto/data-encryption'
import { reportBackgroundFailure } from '../error-tracking'
import type { IntegrationServices } from './contract'
import { syncIntegration } from './engine'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationLeaseError,
  IntegrationProviderError,
  IntegrationProviderNotFoundError,
  IntegrationRateLimitError,
  IntegrationStateError,
  IntegrationValidationError,
} from './errors'
import { hasProviderAdapter } from './registry'

/** Outcomes the connection already tells the person, or a busy lease: nothing to fix in the code. */
const EXPECTED_FAILURES = [
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationLeaseError,
  IntegrationProviderError,
  IntegrationProviderNotFoundError,
  IntegrationRateLimitError,
  IntegrationStateError,
  IntegrationValidationError,
  RejectedCommandError,
]

function reportUnexpected(cause: Cause.Cause<unknown>): Effect.Effect<void> {
  return Effect.sync(() => {
    const failure = Cause.squash(cause)
    const error = failure instanceof DatabaseError ? failure.cause : failure
    if (EXPECTED_FAILURES.some((expected) => error instanceof expected)) return
    reportBackgroundFailure(error, 'automatic-sync')
  })
}

/** Syncs every connection that can go unattended, in sequence; it never fails. */
export function runAutomaticSyncPass(
  env: DataEncryptionEnv,
): Effect.Effect<void, never, IntegrationServices> {
  return Effect.gen(function* () {
    const attempted = new Set<string>()
    for (;;) {
      // Listed again before each one: the person may have disconnected it, or its
      // key may have been rejected, while the previous ones were syncing.
      const next = (yield* repository.listAutomaticSyncConnections()).find(
        (connection) => !attempted.has(connection.id) && hasProviderAdapter(connection.provider),
      )
      if (!next) return
      attempted.add(next.id)
      yield* syncIntegration(next.userId, next.id, env, { automatic: true }).pipe(
        Effect.catchCause(reportUnexpected),
      )
    }
  }).pipe(Effect.catchCause(reportUnexpected))
}
