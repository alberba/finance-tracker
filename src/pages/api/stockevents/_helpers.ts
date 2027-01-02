import { StockEventsApiError } from '../../../lib/server/stockevents'
import { createJsonResponse } from '../../../lib/server/json-response'
import { getDb } from '../../../db/client'
import { getRuntimeEnv } from '../../../lib/server/runtime-env'
import { integrationCredentialsRepository } from '../../../db/repositories'
import { requirePrincipal } from '../../../lib/server/api-auth'
import { runServer } from '../../../lib/server/runtime'
import { stockEventsHttpForRequest } from '../../../lib/server/stockevents-test-http'

export const json = createJsonResponse('no-store')

const STOCKEVENTS_PROVIDER = 'stockevents'

export async function readApiKey(locals: App.Locals): Promise<string> {
  const principal = requirePrincipal(locals)
  const db = getDb()
  const env = getRuntimeEnv(locals)
  const credential = await runServer(
    db,
    integrationCredentialsRepository.getByProvider(principal.userId, STOCKEVENTS_PROVIDER, env),
  )
  return credential?.secret ?? ''
}

/** The network of a request: that of a test identity never reaches Stock Events. */
export const providerHttp = (request: Request, locals: App.Locals): typeof fetch =>
  stockEventsHttpForRequest(request, requirePrincipal(locals), getRuntimeEnv(locals))

/**
 * Our status for a Stock Events failure. The provider's own never goes out: the client reads a
 * 401 as our session having expired.
 */
function statusForProviderFailure(status: number): number {
  if (status === 429 || status === 504) return status
  return status >= 400 && status < 500 ? 422 : 502
}

export function errorResponse(error: unknown): Response {
  if (error instanceof StockEventsApiError) {
    return json({ error: error.message }, statusForProviderFailure(error.status))
  }
  console.error('[stockevents] Provider request failed', error)
  return json({ error: 'Error al contactar con Stock Events' }, 502)
}
