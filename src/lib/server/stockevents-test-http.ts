import type { RuntimeEnv } from './runtime-env'
import { isTestIdentity } from './request-security'

/** Test identities can never call the real Stock Events: a header says what it would answer. */
export function stockEventsHttpForRequest(
  request: Request,
  principal: { provider: string },
  env: RuntimeEnv,
): typeof fetch {
  if (!isTestIdentity(request, principal, env)) return fetch
  const status = Number(request.headers.get('X-Test-Stock-Events-Status') ?? 503)
  return async (_url, init) => {
    if (status >= 400) return Response.json({}, { status })
    return Response.json({ data: init?.method === 'POST' ? { id: 'simulada' } : [] })
  }
}
