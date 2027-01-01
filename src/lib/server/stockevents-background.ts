import { getDb } from '../../db/client'
import { requirePrincipal } from './api-auth'
import { reportBackgroundFailure } from './error-tracking'
import { runServer } from './runtime'
import { getRuntimeEnv } from './runtime-env'
import { deliverTradesOf } from './stockevents-deliveries'
import { stockEventsHttpForRequest } from './stockevents-test-http'

/**
 * Sends what a request has just imported without making it wait, nor fail: what does not get there
 * stays queued for the automatic pass.
 */
export function deliverInBackground(request: Request, locals: App.Locals): void {
  const principal = requirePrincipal(locals)
  const env = getRuntimeEnv(locals)
  void runServer(
    getDb(),
    deliverTradesOf(principal.userId, env),
    stockEventsHttpForRequest(request, principal, env),
  ).catch((error: unknown) => reportBackgroundFailure(error, 'stockevents-deliveries'))
}
