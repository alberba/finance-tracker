/**
 * `GET /api/health` — what Docker and `scripts/deploy.sh` ask to know whether the server can read
 * its database. Public and read-only: the middleware lets it through without a session and also
 * during maintenance.
 */

import type { APIRoute } from 'astro'
import { getDb } from '../../db/client'
import { assertReadable } from '../../db/repositories/health'
import { jsonResponse } from '../../lib/server/api-auth'
import { withoutQueryParameters } from '../../lib/server/error-tracking'
import { runServer } from '../../lib/server/runtime'

export const GET: APIRoute = async () => {
  try {
    await runServer(getDb(), assertReadable())
    return jsonResponse({ status: 'ok' }, 200)
  } catch (error) {
    // Not sent to Sentry: it would repeat every 30 seconds.
    console.error('[health] No se puede leer la base de datos', withoutQueryParameters(error))
    return jsonResponse({ status: 'error' }, 503)
  }
}
