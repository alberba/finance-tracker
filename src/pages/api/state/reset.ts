/**
 * `POST /api/state/reset` — «Empezar de cero»: deletes everything the
 * authenticated user has in the app, integration credentials included, and
 * leaves the account as a new user's. Their sign-in methods and their reports
 * are kept.
 *
 * `revision` is the one the user's backup was taken at. If the data has changed
 * since, nothing is deleted: the backup would not have that change. Nor is it
 * if that backup could not be imported again.
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../../db/client'
import * as integrationCredentialsRepository from '../../../db/repositories/integration-credentials'
import * as syncRepository from '../../../db/repositories/sync'
import { assertBackupRestorable, InvalidBackupError } from '../../../lib/server/data-backup'
import { initializeNewUser } from '../../../lib/server/initialize-new-user'
import { recordSyncChange } from '../../../lib/server/sync/record-change'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { runInTransaction } from '../../../db/repositories/shared'
import { wipeUserData } from '../../../db/repositories/wipe-user-data'
import { runServer } from '../../../lib/server/runtime'

export const POST: APIRoute = async ({ request, locals }) =>
  withApiErrorHandling('/api/state/reset', async () => {
    const principal = requirePrincipal(locals)
    const db = getDb(locals)
    const userId = principal.userId
    const body = (await request.json().catch(() => null)) as { revision?: unknown } | null
    const backupRevision = body?.revision
    if (typeof backupRevision !== 'number' || !Number.isInteger(backupRevision)) {
      return jsonResponse({ error: 'Falta la revisión de la copia. No se ha borrado nada.' }, 400)
    }

    try {
      await assertBackupRestorable(db, userId)
    } catch (error) {
      if (!(error instanceof InvalidBackupError)) throw error
      return jsonResponse({ error: error.message }, 400)
    }

    const wiped = await runInTransaction(db, async (tx) => {
      const { revision } = await runServer(tx, syncRepository.ensureRevision(userId))
      if (backupRevision !== revision) {
        // Asked again because the answer was lost: that wipe is still the only change since.
        const [change] = await runServer(
          tx,
          syncRepository.listChangesSince(userId, backupRevision),
        )
        return (
          revision === backupRevision + 1 &&
          change?.entityType === 'reset' &&
          change.changeType === 'remove'
        )
      }
      await runServer(tx, wipeUserData(userId))
      await runServer(tx, integrationCredentialsRepository.removeByUser(userId))
      await runServer(tx, syncRepository.forgetHistory(userId))
      await runServer(tx, initializeNewUser(userId))
      await runServer(
        tx,
        recordSyncChange(userId, {
          entityType: 'reset',
          entityId: userId,
          // A restore publishes an `update`: devices keep their unsent changes after it, not here.
          changeType: 'remove',
        }),
      )
      return true
    })

    if (!wiped) {
      return jsonResponse({ error: 'Tus datos han cambiado después de hacer la copia.' }, 409)
    }
    return jsonResponse({ ok: true }, 200)
  })
