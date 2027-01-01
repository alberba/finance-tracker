import { publicOrigin } from './public-origin'
import type { RuntimeEnv } from './runtime-env'

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const JSON_BODY_METHODS = new Set(['POST', 'PUT', 'PATCH'])

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

function hasJsonContentType(request: Request): boolean {
  const contentType = request.headers.get('content-type') ?? ''
  return contentType.split(';', 1)[0]?.trim().toLowerCase() === 'application/json'
}

/**
 * Rejects browser cross-site mutations before authentication or route code runs.
 * `trustedOrigin` is the configured public origin: behind a TLS-terminating proxy the
 * server sees `http://`, so the request URL alone would reject the browser's `https://`.
 */
export function rejectUnsafeApiMutation(request: Request, trustedOrigin?: string): Response | null {
  const url = new URL(request.url)
  if (!url.pathname.startsWith('/api/') || !MUTATION_METHODS.has(request.method.toUpperCase())) {
    return null
  }

  const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase()
  if (fetchSite === 'cross-site') {
    return jsonError('Solicitud cross-site rechazada.', 403)
  }

  const origin = request.headers.get('origin')
  if (origin && origin !== url.origin && origin !== trustedOrigin) {
    return jsonError('Origen no permitido.', 403)
  }

  if (JSON_BODY_METHODS.has(request.method.toUpperCase()) && !hasJsonContentType(request)) {
    return jsonError('Content-Type application/json requerido.', 415)
  }

  return null
}

function isLoopback(url: string): boolean {
  const { hostname } = new URL(url)
  return hostname === 'localhost' || hostname === '127.0.0.1'
}

/**
 * Whether the test-only shortcuts may apply. The public origin decides: behind a proxy the
 * request URL is always `localhost` (see `publicOrigin`), so on its own it would let a
 * deployment with `TEST_AUTH_ENABLED` accept forged identities.
 */
export function isLocalTestRequest(request: Request, env: RuntimeEnv | undefined): boolean {
  const origin = publicOrigin(env)
  return origin !== undefined && isLoopback(origin) && isLoopback(request.url)
}

export function requiresAuthentication(request: Request): boolean {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/api/')) {
    return true
  }
  const accept = request.headers.get('accept') ?? ''
  const mode = request.headers.get('sec-fetch-mode') ?? ''
  return accept.includes('text/html') || mode === 'navigate'
}

/** A test identity: what it asks of a provider never reaches the real one. */
export function isTestIdentity(
  request: Request,
  principal: { provider: string },
  env: RuntimeEnv,
): boolean {
  return (
    principal.provider === 'e2e-test-header' &&
    env.TEST_AUTH_ENABLED === 'true' &&
    isLocalTestRequest(request, env)
  )
}
