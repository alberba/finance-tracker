/**
 * `POST /api/data/import` — accepts the same shape `GET
 * /api/data/export` produces (every collection optional) and re-creates it
 * for the authenticated user, inside one transaction. How each row is
 * restored, and what is refused, is in `restoreBackup`.
 *
 * With `?mode=replace` the user's current rows are wiped first, in the same
 * transaction, so restoring a backup leaves exactly the backup — not the
 * backup appended to what was there. Without it the rows are added.
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../../db/client'
import { runInTransaction } from '../../../db/repositories/shared'
import { DATA_EXPORT_FORMAT } from '../../../lib/data-export-format'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { InvalidBackupError, restoreBackup } from '../../../lib/server/data-backup'
import type { BackupRow } from '../../../lib/server/sync/backup-row'

export const POST: APIRoute = async ({ request, locals, url }) =>
  withApiErrorHandling('/api/data/import', async () => {
    const principal = requirePrincipal(locals)

    let body: BackupRow
    try {
      const parsedBody = await request.json()
      if (!parsedBody || typeof parsedBody !== 'object') {
        return jsonResponse({ error: 'Payload de importación inválido.' }, 400)
      }
      body = parsedBody as BackupRow
    } catch {
      return jsonResponse({ error: 'Cuerpo JSON inválido.' }, 400)
    }

    if (body.format !== undefined && body.format !== DATA_EXPORT_FORMAT) {
      return jsonResponse(
        {
          error:
            'El archivo no es una copia exportada desde esta versión. Exporta de nuevo desde Datos.',
        },
        400,
      )
    }

    const replace = url?.searchParams.get('mode') === 'replace'
    try {
      const summary = await runInTransaction(getDb(locals), (tx) =>
        restoreBackup(tx, principal.userId, body, { replace }),
      )
      return jsonResponse({ ok: true, ...summary }, 200)
    } catch (error) {
      if (!(error instanceof InvalidBackupError)) throw error
      return jsonResponse({ error: `${error.message} No se ha importado nada.` }, 400)
    }
  })
