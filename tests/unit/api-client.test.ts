import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ApiClientError,
  INVALID_RESPONSE_MESSAGE,
  OFFLINE_MESSAGE,
  SERVER_ERROR_MESSAGE,
  SESSION_EXPIRED_MESSAGE,
} from '../../src/lib/client/api-error'
import {
  requestApiJson as requestApiJsonEffect,
  type ApiRequestInit,
} from '../../src/lib/client/api-client'
import { reportApiErrorToSentry } from '../../src/lib/client/error-reporting'
import { runClientHttp } from '../../src/lib/client/runtime'

/** El efecto se ejecuta en el borde, igual que hace un manejador de Vue. */
function requestApiJson<T>(endpoint: string, init: ApiRequestInit): Promise<T> {
  return runClientHttp(requestApiJsonEffect<T>(endpoint, init))
}

const sentry = vi.hoisted(() => ({ captureException: vi.fn(), withScope: vi.fn() }))

vi.mock('../../src/lib/client/error-reporting', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/client/error-reporting')>()
  // Espía que delega en la implementación real (cubierta en error-reporting.test.ts).
  return { reportApiErrorToSentry: vi.fn(actual.reportApiErrorToSentry) }
})

// El SDK real nunca se carga.
vi.mock('../../src/lib/client/sentry-loader', () => ({ loadSentry: async () => sentry }))

const reportMock = vi.mocked(reportApiErrorToSentry)
const FALLBACK_MESSAGE = 'No se pudieron cargar los eventos'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Cuerpo de una pantalla de un proxy o de un 502 HTML. */
function htmlResponse(status: number): Response {
  return new Response('<!doctype html><html><body>Access denied</body></html>', { status })
}

async function captureApiError(promise: Promise<unknown>): Promise<ApiClientError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof ApiClientError) return error
    throw error
  }
  throw new Error('Se esperaba que la petición fallara con un ApiClientError')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('requestApiJson sin respuesta HTTP', () => {
  it('convierte un fetch rechazado en un error de conexión reportado', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)

    const error = await captureApiError(
      requestApiJson('/api/stockevents', { fallbackMessage: FALLBACK_MESSAGE }),
    )

    expect(error).toBeInstanceOf(ApiClientError)
    expect(error.category).toBe('offline')
    expect(error.message).toBe(OFFLINE_MESSAGE)
    expect(error.status).toBeUndefined()
    expect(reportMock).toHaveBeenCalledTimes(1)
    expect(reportMock).toHaveBeenCalledWith(error)
  })
})

describe('requestApiJson con cuerpo que no es JSON', () => {
  it('lo trata como respuesta inválida y reporta una sola vez', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('<!doctype html>', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const error = await captureApiError(
      requestApiJson('/api/state', { fallbackMessage: FALLBACK_MESSAGE }),
    )

    expect(error.category).toBe('invalid-response')
    expect(error.message).toBe(INVALID_RESPONSE_MESSAGE)
    expect(error.status).toBe(200)
    expect(reportMock).toHaveBeenCalledTimes(1)
  })

  it('un 401 con cuerpo HTML sigue siendo sesión vencida, no respuesta inválida', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(htmlResponse(401)))

    const error = await captureApiError(
      requestApiJson('/api/stockevents', { fallbackMessage: FALLBACK_MESSAGE }),
    )

    expect(error.category).toBe('session-expired')
    expect(error.message).toBe(SESSION_EXPIRED_MESSAGE)
    expect(error.status).toBe(401)
    expect(reportMock).toHaveBeenCalledTimes(1)
  })

  it('un 503 con cuerpo HTML usa el texto por defecto del servidor caído', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(htmlResponse(503)))

    const error = await captureApiError(
      requestApiJson('/api/stockevents/sync', { fallbackMessage: FALLBACK_MESSAGE }),
    )

    expect(error.category).toBe('server-error')
    expect(error.message).toBe(SERVER_ERROR_MESSAGE)
    expect(error.status).toBe(503)
    expect(reportMock).toHaveBeenCalledTimes(1)
  })

  it('un 400 con cuerpo HTML cae al mensaje del flujo y queda fuera de Sentry', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(htmlResponse(400)))

    const error = await captureApiError(
      requestApiJson('/api/stockevents', { fallbackMessage: FALLBACK_MESSAGE }),
    )

    expect(error.category).toBe('api-error')
    expect(error.message).toBe(FALLBACK_MESSAGE)
    expect(error.status).toBe(400)
    expect(reportMock).not.toHaveBeenCalled()
  })
})

describe('requestApiJson con respuesta de error', () => {
  it('trata el 401 como sesión vencida sin filtrar el texto del servidor', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ error: 'Token caducado.' }, 401))
    vi.stubGlobal('fetch', fetchMock)

    const error = await captureApiError(
      requestApiJson('/api/stockevents', { fallbackMessage: FALLBACK_MESSAGE }),
    )

    expect(error.category).toBe('session-expired')
    expect(error.message).toBe(SESSION_EXPIRED_MESSAGE)
    expect(error.message).not.toBe('Token caducado.')
    expect(error.status).toBe(401)
    expect(reportMock).toHaveBeenCalledTimes(1)
  })
})
