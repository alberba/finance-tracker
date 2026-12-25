import { beforeEach, describe, expect, it, vi } from 'vitest'

// Se mockea el SDK para que el real nunca se cargue: lo que se fija acá es el
// contrato de privacidad de lo que sale hacia Sentry.
const sentry = vi.hoisted(() => ({ captureException: vi.fn(), withScope: vi.fn() }))

vi.mock('@sentry/node', () => sentry)

import { DrizzleQueryError } from 'drizzle-orm/errors'
import { reportApiRouteFailure, reportBackgroundFailure } from '../../src/lib/server/error-tracking'

type ScopeHandler = (scope: { setTag: ReturnType<typeof vi.fn> }) => void

const setTag = vi.fn()

beforeEach(() => {
  sentry.withScope.mockImplementation((handler: ScopeHandler) => {
    // El scope expone solo setTag: cualquier otro adjunto reventaría el test en
    // vez de viajar a Sentry con datos financieros.
    handler({ setTag })
  })
})

function routeError(): Error {
  return new Error('fallo inesperado en la ruta')
}

describe('reportApiRouteFailure', () => {
  it('manda la ruta y el estado del endpoint, en ese orden y como texto', () => {
    const error = routeError()

    reportApiRouteFailure(error, { route: '/api/issues/report', status: 500 })

    expect(setTag.mock.calls).toEqual([
      ['api.route', '/api/issues/report'],
      ['http.response.status_code', '500'],
    ])
  })

  it('reporta exactamente el error recibido, una sola vez', () => {
    const error = routeError()

    reportApiRouteFailure(error, { route: '/api/sync', status: 500 })

    expect(sentry.captureException).toHaveBeenCalledTimes(1)
    expect(sentry.captureException).toHaveBeenCalledWith(error)
  })

  it('manda la causa de una consulta fallida, sin los parámetros que lleva su mensaje', () => {
    const cause = new Error('no such table: auth_session')
    const error = new DrizzleQueryError('select ?', ['token-de-sesion'], cause)

    reportApiRouteFailure(error, { route: '/', status: 500 })

    expect(sentry.captureException).toHaveBeenCalledExactlyOnceWith(cause)
  })

  it('sin la petición, el evento no lleva la URL ni su token de invitación', () => {
    const addEventProcessor = vi.fn()
    sentry.withScope.mockImplementation((handler: (scope: unknown) => void) =>
      handler({ setTag, addEventProcessor }),
    )

    reportApiRouteFailure(routeError(), { route: '/login', status: 500, withoutRequest: true })

    const event = { request: { url: 'https://app.example.test/login?invitation=secreto' } }
    expect(addEventProcessor.mock.calls[0]?.[0](event)).toEqual({})
  })

  it('no relanza si el SDK falla al reportar, y deja el fallo en el log', () => {
    // El reporte es best-effort: la respuesta HTTP que el wrap está por
    // devolver no puede caerse porque la telemetría falló.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    sentry.withScope.mockImplementation(() => {
      throw new Error('el SDK de Sentry falló')
    })

    expect(() => {
      reportApiRouteFailure(routeError(), { route: '/api/issues/report', status: 500 })
    }).not.toThrow()

    expect(sentry.captureException).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalledTimes(1)
    expect(consoleError.mock.calls[0]?.[0]).toContain('/api/issues/report')
  })
})

describe('reportBackgroundFailure', () => {
  it('no arrastra nada de la petición que arrancó la tarea', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const addEventProcessor = vi.fn()
    sentry.withScope.mockImplementation((handler: (scope: unknown) => void) =>
      handler({ setTag, addEventProcessor }),
    )

    reportBackgroundFailure(new Error('fallo'), 'tarea')

    const event = {
      request: { url: 'https://app.example.test/login?invitation=secreto' },
      user: { email: 'persona@example.test' },
      breadcrumbs: [{ message: 'GET /api/bootstrap' }],
      message: 'fallo',
    }
    expect(addEventProcessor.mock.calls[0]?.[0](event)).toEqual({ message: 'fallo' })
  })
})
