/**
 * `GET /api/data/export` — pure read, never writes. Dumps the
 * authenticated user's full private dataset as JSON, for backup or
 * rollback (`readBackup`).
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../../db/client'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { readBackup } from '../../../lib/server/data-backup'

export const GET: APIRoute = async ({ locals }) =>
  withApiErrorHandling('/api/data/export', async () => {
    const principal = requirePrincipal(locals)
    return jsonResponse(await readBackup(getDb(locals), principal.userId), 200)
  })
