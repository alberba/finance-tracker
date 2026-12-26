/** Better Auth session and CSRF boundary for private pages and APIs. */

import type { APIContext, MiddlewareNext } from 'astro'
import { defineMiddleware } from 'astro/middleware'
import { getDb } from './db/client'
import { authenticatedPrincipal } from './db/repositories/authentication'
import { createAuthentication } from './lib/server/auth/better-auth'
import { resolvePrincipal, type AuthPrincipal } from './lib/server/auth/principal'
import { getRuntimeEnv, type RuntimeEnv } from './lib/server/runtime-env'
import {
  initServerErrorTracking,
  reportApiRouteFailure,
  withoutQueryParameters,
} from './lib/server/error-tracking'
import { isPublicDemoNavigation } from './lib/server/demo-access'
import { startAutomaticSync } from './lib/server/integrations/automatic-sync'
import { isMaintenanceMode, maintenanceResponse } from './lib/server/maintenance'
import './lib/server/provider-adapters'
import { publicOrigin } from './lib/server/public-origin'
import {
  isLocalTestRequest,
  rejectUnsafeApiMutation,
  requiresAuthentication,
} from './lib/server/request-security'
import { runServer } from './lib/server/runtime'
import { statusResponse } from './lib/server/status-page'

/** Test-only principal injection; requires TEST_AUTH_ENABLED and a loopback public origin. */
export const TEST_USER_EMAIL_HEADER = 'X-Test-User-Email'
export const TEST_AUTH_PROVIDER = 'e2e-test-header'

function jsonUnauthorized(message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  })
}

function isTestAuthEnabled(env: RuntimeEnv | undefined): boolean {
  return env?.TEST_AUTH_ENABLED === 'true'
}

function wrongQueueIdentity(request: Request, pathname: string, userId: string): boolean {
  const queueIdentity = request.headers.get('X-Finance-User-Id')
  return Boolean((queueIdentity || pathname === '/api/sync') && queueIdentity !== userId)
}

type Authentication = ReturnType<typeof createAuthentication>
const sessionAuthentication = new WeakMap<
  ReturnType<typeof getDb>,
  { env: RuntimeEnv; auth: Authentication }
>()

/**
 * One Better Auth instance per connection for the session check: assembling its
 * plugins and adapter again cost more than reading the session, on every
 * request (open tabs ask for changes every five seconds).
 */
function authenticationFor(db: ReturnType<typeof getDb>, env: RuntimeEnv): Authentication {
  const known = sessionAuthentication.get(db)
  if (known?.env === env) return known.auth
  const auth = createAuthentication(db, env)
  sessionAuthentication.set(db, { env, auth })
  return auth
}

export const onRequest = defineMiddleware(async (context, next) => {
  const env = getRuntimeEnv(context.locals)
  // Idempotente. En Node nadie más inicializa Sentry: sin esto no sale ningún evento.
  initServerErrorTracking(env?.SENTRY_DSN)

  const healthCheck = new URL(context.request.url).pathname === '/api/health'
  if (isMaintenanceMode(env)) return healthCheck ? next() : maintenanceResponse(context.request)
  // Una vez por proceso: basta la petición del healthcheck, sin esperar a que alguien abra la app.
  startAutomaticSync({ env, dev: import.meta.env.DEV, db: getDb })
  if (healthCheck) return next()

  try {
    return await answer(context, next, env)
  } catch (error) {
    return serverFailure(context, error)
  }
})

/** A failure of the database or of a render: never a 401, which would read as an expired session. */
function serverFailure(context: APIContext, error: unknown): Response {
  const status = 500
  console.error(
    `[middleware] Unhandled error in ${context.routePattern}`,
    withoutQueryParameters(error),
  )
  reportApiRouteFailure(error, { route: context.routePattern, status, withoutRequest: true })
  return statusResponse(context.request, {
    status,
    error: 'Error interno del servidor.',
    title: 'No se ha podido abrir la página',
    message:
      'El servidor ha fallado. Tus datos están a salvo; vuelve a intentarlo en unos minutos.',
  })
}

async function answer(
  context: APIContext,
  next: MiddlewareNext,
  env: RuntimeEnv,
): Promise<Response> {
  if (isPublicDemoNavigation(context.request)) return next()

  const pathname = new URL(context.request.url).pathname
  const publicAuthentication =
    pathname === '/login' || pathname === '/api/recover-access' || pathname.startsWith('/api/auth/')

  const unsafeMutation = rejectUnsafeApiMutation(context.request, publicOrigin(env))
  if (unsafeMutation) return unsafeMutation
  if (publicAuthentication) return next()

  // The test identity header is inert unless both conditions hold. Cf-Access
  // headers are intentionally ignored and can never create a principal.
  if (isTestAuthEnabled(env) && isLocalTestRequest(context.request, env)) {
    const testEmail = context.request.headers.get(TEST_USER_EMAIL_HEADER)?.trim().toLowerCase()
    if (testEmail) {
      let testPrincipal: AuthPrincipal | undefined
      try {
        testPrincipal = await runServer(
          getDb(),
          resolvePrincipal({
            provider: TEST_AUTH_PROVIDER,
            subject: testEmail,
            email: testEmail,
          }),
        )
      } catch (error) {
        const message =
          error instanceof Error ? error.message : 'No se pudo resolver el principal de prueba.'
        console.warn(`[middleware] test-auth-shim failed: ${message}`)
      }
      if (testPrincipal) {
        if (wrongQueueIdentity(context.request, pathname, testPrincipal.userId)) {
          return jsonUnauthorized('Has entrado con otra cuenta. Vuelve a entrar con la de antes.')
        }
        context.locals.principal = testPrincipal
        const response = await next()
        response.headers.set('Cache-Control', 'no-store')
        return response
      }
    }
  }

  const db = getDb()
  const auth = authenticationFor(db, env)
  const readSession = (disableRefresh: boolean) =>
    auth.api.getSession({
      headers: context.request.headers,
      query: { disableCookieCache: true, disableRefresh },
      asResponse: true,
    })
  let sessionResponse = await readSession(false)
  // With a full disk the hourly renewal cannot be written, but the session is still valid to read.
  if (sessionResponse.status >= 500) sessionResponse = await readSession(true)
  // Better Auth answers a database failure with a 500 of its own instead of throwing.
  if (sessionResponse.status >= 500) throw new Error('Better Auth no pudo leer la sesión.')
  const session = (await sessionResponse.json()) as {
    user?: { id: string; emailVerified: boolean }
  } | null
  if (session?.user?.emailVerified) {
    context.locals.principal =
      (await runServer(db, authenticatedPrincipal(session.user.id))) ?? undefined
  }
  if (
    !context.locals.principal &&
    requiresAuthentication(context.request) &&
    !publicAuthentication
  ) {
    return pathname.startsWith('/api/')
      ? jsonUnauthorized('Inicia sesión para continuar.')
      : context.redirect('/login', 302)
  }
  if (
    context.locals.principal &&
    wrongQueueIdentity(context.request, pathname, context.locals.principal.userId)
  ) {
    return jsonUnauthorized('Has entrado con otra cuenta. Vuelve a entrar con la de antes.')
  }
  const response = await next()
  for (const cookie of sessionResponse.headers.getSetCookie())
    response.headers.append('Set-Cookie', cookie)
  response.headers.set('Cache-Control', 'no-store')
  return response
}
