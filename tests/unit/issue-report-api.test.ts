import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/scripts/demo-mode', () => ({
  isDemoMode: vi.fn(() => false),
}))

import { runClientHttp } from '../../src/lib/client/runtime'
import {
  type ReportResponse,
  type ReportPayload,
  submitIssueReport as submitIssueReportEffect,
} from '../../src/services/issue-report-api'

/** El efecto se ejecuta en el borde, igual que el manejador del panel. */
function submitIssueReport(payload: ReportPayload): Promise<ReportResponse> {
  return runClientHttp(submitIssueReportEffect(payload))
}

const FALLBACK_MESSAGE = 'No se pudo crear la issue.'

const payload: ReportPayload = {
  type: 'bug',
  summary: 'El saldo no cuadra',
  description: 'Después de importar el extracto el saldo queda distinto.',
  section: 'dashboard',
  context: {
    userAgent: 'vitest',
    pathname: '/dashboard',
    timestamp: '2026-08-23T00:00:00.000Z',
  },
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('submitIssueReport con respuesta de error', () => {
  it('usa el mensaje del flujo cuando el 400 no explica nada', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse({ ok: false }, 400))
    vi.stubGlobal('fetch', fetchMock)

    const result = await submitIssueReport(payload)

    expect(result).toEqual({ ok: false, error: FALLBACK_MESSAGE })
  })
})
