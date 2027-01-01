import type { APIRoute } from 'astro'

import { getDb } from '../../../db/client'
import {
  integrationCredentialsRepository,
  stockeventsDeliveriesRepository,
} from '../../../db/repositories'
import { jsonResponse, requirePrincipal, withApiErrorHandling } from '../../../lib/server/api-auth'
import { getRuntimeEnv } from '../../../lib/server/runtime-env'
import { runServer } from '../../../lib/server/runtime'
import { maskApiKey } from '../../../lib/server/stockevents'

const PROVIDER = 'stockevents'
const MAX_API_KEY_LENGTH = 512

async function getCredential(locals: App.Locals) {
  const principal = requirePrincipal(locals)
  const db = getDb()
  const env = getRuntimeEnv(locals)
  const credential = await runServer(
    db,
    integrationCredentialsRepository.getByProvider(principal.userId, PROVIDER, env),
  )
  return { credential, db, env, userId: principal.userId }
}

export const GET: APIRoute = async ({ locals }) =>
  withApiErrorHandling('/api/integrations/stockevents', async () => {
    const { credential } = await getCredential(locals)
    return jsonResponse(
      credential
        ? { configured: true, maskedKey: maskApiKey(credential.secret) }
        : { configured: false },
      200,
    )
  })

export const PUT: APIRoute = async ({ request, locals }) =>
  withApiErrorHandling('/api/integrations/stockevents', async () => {
    const body = (await request.json()) as { apiKey?: unknown }
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!apiKey || apiKey.length > MAX_API_KEY_LENGTH) {
      return jsonResponse({ error: 'API key inválida.' }, 400)
    }

    const { credential, db, env, userId } = await getCredential(locals)
    if (credential) {
      // The version read a moment ago guards the write, so a credential another
      // writer rotated in between is not clobbered with a stale intent
      // (audit §6.1). When that happens the intent is still "this key is now
      // the key", so it is re-read and retried once rather than surfaced as an
      // error the user can do nothing about.
      const updated = await runServer(
        db,
        integrationCredentialsRepository.update(
          userId,
          credential.id,
          { secret: apiKey },
          env,
          credential.version,
        ),
      )
      if (!updated) {
        const current = await runServer(
          db,
          integrationCredentialsRepository.get(userId, credential.id, env),
        )
        if (current) {
          await runServer(
            db,
            integrationCredentialsRepository.update(
              userId,
              current.id,
              { secret: apiKey },
              env,
              current.version,
            ),
          )
        }
      }
    } else {
      await runServer(
        db,
        integrationCredentialsRepository.create(
          userId,
          { provider: PROVIDER, secret: apiKey },
          env,
        ),
      )
    }
    // What the previous key could not send waits for this one: the next pass takes it.
    await runServer(db, stockeventsDeliveriesRepository.retry(userId, Date.now(), 'key-rejected'))
    return jsonResponse({ configured: true, maskedKey: maskApiKey(apiKey) }, 200)
  })

export const DELETE: APIRoute = async ({ locals }) =>
  withApiErrorHandling('/api/integrations/stockevents', async () => {
    const { credential, db, userId } = await getCredential(locals)
    if (credential) {
      await runServer(db, integrationCredentialsRepository.remove(userId, credential.id))
    }
    return jsonResponse({ configured: false }, 200)
  })
