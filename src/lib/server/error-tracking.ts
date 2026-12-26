/** Server-side error tracking for unhandled API route failures. */

import * as Sentry from '@sentry/node'
import { DrizzleQueryError } from 'drizzle-orm/errors'
import { isLoopbackHost } from '../loopback-host'
import type { RuntimeEnv } from './runtime-env'
import { sentryServerOptions } from './sentry-options'

export interface ApiRouteFailure {
  /** Route pattern of the failing endpoint, for example `/api/issues/report`. */
  route: string
  status: number
  /** Leaves out everything about the request: its URL can carry an invitation token. */
  withoutRequest?: boolean
}

/** A failed query's message lists its parameters: its cause does not. */
export function withoutQueryParameters(error: unknown): unknown {
  for (let origin = error; origin instanceof Error; origin = origin.cause)
    if (origin instanceof DrizzleQueryError)
      return origin.cause ?? new Error('Falló una consulta a la base de datos.')
  return error
}

function isolatePrivateReportEvent(scope: Sentry.Scope) {
  scope.addEventProcessor?.((event) => {
    delete event.request
    delete event.user
    delete event.breadcrumbs
    delete event.extra
    delete event.contexts
    return event
  })
}

function isPrivateReportRoute(route: string) {
  return /^\/api\/(?:issues\/report|reports|report-files|support\/reports)(?:\/|$)/.test(route)
}

/**
 * Privacy contract: to Sentry travel the two tags we set (`api.route` and
 * `http.response.status_code`) plus the exception itself, whose type, message
 * and stack are what make a server failure diagnosable. Never request or
 * response bodies, headers, credentials, `extra`, `contexts` or financial data.
 *
 * The rule that keeps that promise true: an `Error` message on this path must
 * not echo an upstream request or response body. `createIssueFromWebReport` in
 * `github-issues.ts` is the example to follow: its message names the GitHub
 * status only. Private report routes also drop request data and breadcrumbs
 * so a failed write cannot attach the submitted text.
 */
export function reportApiRouteFailure(error: unknown, failure: ApiRouteFailure): void {
  try {
    Sentry.withScope((scope) => {
      if (failure.withoutRequest || isPrivateReportRoute(failure.route))
        isolatePrivateReportEvent(scope)
      scope.setTag('api.route', failure.route)
      scope.setTag('http.response.status_code', String(failure.status))
      Sentry.captureException(withoutQueryParameters(error))
    })
  } catch {
    // El reporte es best-effort: la respuesta HTTP no puede fallar porque la
    // telemetría falló. Por eso no se relanza, y el fallo queda en un log fijo
    // que no incluye el error (evita arrastrar datos del evento). El SDK del
    // servidor no adjunta la integración `Console`, así que este log no vuelve
    // a entrar a Sentry.
    console.error(`[api] No se pudo reportar a Sentry el fallo de ${failure.route}.`)
  }
}

/**
 * A failure outside any request. Same privacy contract as `reportApiRouteFailure`; the scope is
 * emptied because a timer inherits the one of the request that started it.
 */
export function reportBackgroundFailure(error: unknown, task: string): void {
  const reported = withoutQueryParameters(error)
  console.error(`[${task}] Unhandled error`, reported)
  try {
    Sentry.withScope((scope) => {
      isolatePrivateReportEvent(scope)
      scope.setTag('background.task', task)
      Sentry.captureException(reported)
    })
  } catch {
    console.error(`[${task}] No se pudo reportar el fallo a Sentry.`)
  }
}

let initialized = false

/**
 * Inicializa Sentry en el servidor. Sin DSN no se inicializa, y
 * `captureException` queda en no-op. Tampoco en desarrollo ni con un
 * `BETTER_AUTH_URL` de esta misma máquina, aunque el entorno traiga un DSN.
 */
export function initServerErrorTracking(env: RuntimeEnv | undefined): void {
  const dsn = env?.SENTRY_DSN
  if (initialized || !dsn || import.meta.env.DEV) return
  // Not `publicOrigin`: `example.com:443` has the origin `null`, which is not a URL. Unparsable is not local.
  if (isLoopbackHost(URL.parse(env.BETTER_AUTH_URL ?? '')?.hostname)) return
  initialized = true
  try {
    Sentry.init(sentryServerOptions(dsn))
  } catch {
    console.error('[api] No se pudo inicializar Sentry en el servidor.')
  }
}

/** Fallo de un servicio auxiliar del reporte que no impide crear la issue. */
export interface ReportSideFailure {
  stage: 'track' | 'upload'
  /** Motivo corto y fijo (`http-401`, `timeout`, `shape`, `network`...); nunca texto ajeno. */
  reason: string
}

export type ReportSideFailureReporter = (failure: ReportSideFailure) => void

/**
 * Un evento por fallo, con mensaje fijo y dos tags. Mismo contrato de
 * privacidad que `reportApiRouteFailure`: ni el cuerpo de la respuesta del
 * proveedor, ni la clave, ni el texto del usuario viajan a Sentry.
 */
export const reportReportSideFailure: ReportSideFailureReporter = (failure) => {
  try {
    Sentry.withScope((scope) => {
      isolatePrivateReportEvent(scope)
      scope.setTag('report.stage', failure.stage)
      scope.setTag('report.reason', failure.reason)
      // Sin esto Sentry agrupa por la pila, que es la misma para todos los
      // fallos auxiliares, y los mezcla en una sola issue.
      scope.setFingerprint(['report-side-failure', failure.stage, failure.reason])
      Sentry.captureMessage(
        `Fallo auxiliar del reporte web (${failure.stage}: ${failure.reason})`,
        'warning',
      )
    })
  } catch {
    console.error('[api] No se pudo reportar a Sentry el fallo auxiliar del reporte.')
  }
}

/** Reference for a provider callback or server failure, without credentials or provider text. */
export function reportAccessFailure(): string | undefined {
  try {
    const client = Sentry.getClient()
    if (!client?.getDsn() || client.getOptions().enabled === false) return undefined
    const id = Sentry.withScope((scope) => {
      scope.setTag('api.route', '/api/auth')
      isolatePrivateReportEvent(scope)
      return Sentry.captureMessage('No se pudo completar el acceso.')
    })
    return /^[a-f0-9]{32}$/.test(id) ? id : undefined
  } catch {
    return undefined
  }
}
