/**
 * Unattended sync of every imported provider connection.
 *
 * A pass walks the connections one by one through the common engine, which
 * keeps the lease, the overlap, the cursor and the reconciliation. Provider
 * modules register their adapters before the first pass; nothing here names one.
 */

import { Cause, Effect } from 'effect'
import { AUTOMATIC_SYNC_MINUTES } from '../../../config/automatic-sync'
import { DatabaseError, type Database } from '../../../db/database'
import * as repository from '../../../db/repositories/integrations'
import { RejectedCommandError, type Db } from '../../../db/repositories/shared'
import type { DataEncryptionEnv } from '../crypto/data-encryption'
import { reportBackgroundFailure } from '../error-tracking'
import { isMaintenanceMode } from '../maintenance'
import { runServer } from '../runtime'
import type { RuntimeEnv } from '../runtime-env'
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

/** Leaves the server time to answer its first requests; a deploy that is rolled back never syncs. */
export const AUTOMATIC_SYNC_FIRST_DELAY_MS = 60_000
const AUTOMATIC_SYNC_INTERVAL_MS = AUTOMATIC_SYNC_MINUTES * 60_000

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

/** The connections a pass syncs. The panel announces the automatic sync from this same list. */
export function listAutomaticSyncConnections(): Effect.Effect<
  repository.AutomaticSyncConnection[],
  DatabaseError,
  Database
> {
  return repository
    .listAutomaticSyncConnections()
    .pipe(Effect.map((rows) => rows.filter((row) => hasProviderAdapter(row.provider))))
}

/** Syncs every connection that can go unattended, in sequence: one failing does not stop the rest. */
export function runAutomaticSyncPass(
  env: DataEncryptionEnv,
): Effect.Effect<void, DatabaseError, IntegrationServices> {
  return Effect.gen(function* () {
    const attempted = new Set<string>()
    for (;;) {
      // Listed again before each one: the person may have disconnected it, or its
      // key may have been rejected, while the previous ones were syncing.
      const next = (yield* listAutomaticSyncConnections()).find(
        (connection) => !attempted.has(connection.id),
      )
      if (!next) return
      attempted.add(next.id)
      yield* syncIntegration(next.userId, next.id, env, { automatic: true }).pipe(
        Effect.catchCause(reportUnexpected),
      )
    }
  })
}

export interface AutomaticSyncOptions {
  env: RuntimeEnv
  /** `astro dev` works with copies of real data: it must not sync on its own. */
  dev: boolean
  db: () => Db
}

let stopCurrent: (() => void) | undefined

/**
 * Schedules the passes of this process: one shortly after starting and then
 * one per interval. Only the first call counts. Test identities never reach a
 * real provider, so it stays off with them, in development and in maintenance.
 */
export function startAutomaticSync({ env, dev, db }: AutomaticSyncOptions): () => void {
  if (stopCurrent) return stopCurrent
  if (dev || env.TEST_AUTH_ENABLED === 'true' || isMaintenanceMode(env)) return () => {}

  let running = false
  const pass = async () => {
    if (running) return
    running = true
    try {
      await runServer(db(), runAutomaticSyncPass(env))
    } catch (error) {
      reportBackgroundFailure(error, 'automatic-sync')
    } finally {
      running = false
    }
  }
  let interval: ReturnType<typeof setInterval> | undefined
  const first = setTimeout(() => {
    interval = setInterval(pass, AUTOMATIC_SYNC_INTERVAL_MS)
    interval.unref()
    void pass()
  }, AUTOMATIC_SYNC_FIRST_DELAY_MS)
  first.unref()

  stopCurrent = () => {
    clearTimeout(first)
    clearInterval(interval)
    stopCurrent = undefined
  }
  return stopCurrent
}
