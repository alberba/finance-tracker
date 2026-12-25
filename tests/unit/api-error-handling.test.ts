import { beforeEach, describe, expect, it, vi } from 'vitest'

// Se mockea el módulo de tracking para que el SDK real de Sentry no se importe:
// acá solo se comprueba cuándo y con qué se reporta.
const errorTracking = vi.hoisted(() => ({ reportApiRouteFailure: vi.fn() }))

vi.mock('../../src/lib/server/error-tracking', () => errorTracking)

import { UnauthorizedError, withApiErrorHandling } from '../../src/lib/server/api-auth'

const ROUTE = '/api/issues/report'

beforeEach(() => {})

describe('withApiErrorHandling', () => {
  it('convierte un error inesperado en 500 con el cuerpo y las cabeceras de siempre', async () => {
    const response = await withApiErrorHandling(ROUTE, async () => {
      throw new Error('explosión en el handler')
    })

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Error interno del servidor.' })
    expect(response.headers.get('Content-Type')).toBe('application/json')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('responde 401 con el mensaje del error y no reporta nada', async () => {
    const response = await withApiErrorHandling(ROUTE, async () => {
      throw new UnauthorizedError('Se requiere autenticación.')
    })

    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'Se requiere autenticación.' })
    expect(errorTracking.reportApiRouteFailure).not.toHaveBeenCalled()
  })
})
