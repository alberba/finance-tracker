import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import { requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { runServer } from '../../../lib/server/runtime'
import { getRuntimeEnv } from '../../../lib/server/runtime-env'
import { countUndelivered, retryUndelivered } from '../../../lib/server/stockevents-deliveries'
import { json, providerHttp } from './_helpers'

/** How many trades have not reached Stock Events. */
export const GET: APIRoute = async ({ locals }) =>
  withApiErrorHandling('/api/stockevents/deliveries', async () => {
    const { userId } = requirePrincipal(locals)
    return json({ undelivered: await runServer(getDb(), countUndelivered(userId)) })
  })

/** «Reintentar»: sends them now, and says how many are still left. */
export const POST: APIRoute = async ({ request, locals }) =>
  withApiErrorHandling('/api/stockevents/deliveries', async () => {
    const { userId } = requirePrincipal(locals)
    const undelivered = await runServer(
      getDb(),
      retryUndelivered(userId, getRuntimeEnv(locals)),
      providerHttp(request, locals),
    )
    return json({ undelivered })
  })
