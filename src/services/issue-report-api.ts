import { Effect } from 'effect'
import type { ReportDiagnostic } from '../domain/reports/diagnostic'
import type { ReportBlock } from '../domain/reports/report-blocks'
import { REPORT_MAYBE_CREATED_MESSAGE } from '../domain/reports/submission'

import { requestApiJson } from '../lib/client/api-client'
import type { ApiClientError } from '../lib/client/api-error'
import type { ClientHttp } from '../lib/client/http'
import { isDemoMode } from '../scripts/demo-mode'

export type ReportType = 'bug' | 'feature' | 'enhancement'

/** Imagen en base64 dentro del mismo JSON; el servidor vuelve a validarla. */
export interface ReportAttachment {
  name: string
  contentType: string
  data: string
}

export interface ReportPayload {
  type: ReportType
  summary: string
  /** Opcional: se omite del payload cuando la persona no escribe nada. */
  description?: string
  publishText?: boolean
  section: string
  /** El bloque señalado en la pantalla; sin él, el reporte es de toda la pantalla. */
  block?: ReportBlock
  context?: {
    userAgent: string
    pathname: string
    timestamp: string
  }
  diagnostic?: ReportDiagnostic
  receipt?: string
  /** Opcional: se omite del payload cuando no hay capturas. */
  attachments?: ReportAttachment[]
}

interface ReportResponseOk {
  ok: true
  issueNumber: number
  issueUrl: string
  /** `false` si la issue se creó pero no se pudo registrar en «Tus reportes». */
  tracked: boolean
  receipt?: string
}

interface ReportResponseError {
  ok: false
  error: string
}

export type ReportResponse = ReportResponseOk | ReportResponseError

export const ISSUE_REPORT_ENDPOINT = '/api/issues/report'

const FALLBACK_MESSAGE = 'No se pudo crear la issue.'

/** Sin respuesta propia (corte o espera agotada en el proxy), el servidor pudo seguir y crearla. */
const isUnconfirmed = (error: ApiClientError) =>
  error.category === 'offline' ||
  error.category === 'invalid-response' ||
  error.status === 502 ||
  error.status === 504

export const submitIssueReport = (
  payload: ReportPayload,
): Effect.Effect<ReportResponse, never, ClientHttp> => {
  if (isDemoMode()) {
    return Effect.succeed({
      ok: false,
      error: 'Los reportes no se envían desde el modo demo.',
    })
  }

  return requestApiJson<ReportResponse>(ISSUE_REPORT_ENDPOINT, {
    method: 'POST',
    body: payload,
    fallbackMessage: FALLBACK_MESSAGE,
  }).pipe(
    Effect.match({
      onFailure: (error) =>
        ({
          ok: false,
          error: isUnconfirmed(error) ? REPORT_MAYBE_CREATED_MESSAGE : error.message,
        }) as const,
      onSuccess: (body) => body,
    }),
  )
}
