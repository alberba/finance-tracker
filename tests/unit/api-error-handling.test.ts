import { beforeEach, describe, expect, it, vi } from 'vitest'

// Solo se sustituye el envío a Sentry: acá se comprueba cuándo y con qué se reporta.
const errorTracking = vi.hoisted(() => ({ reportApiRouteFailure: vi.fn() }))

vi.mock('../../src/lib/server/error-tracking', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/server/error-tracking')>()),
  ...errorTracking,
}))

import { DrizzleQueryError } from 'drizzle-orm/errors'
import { UnauthorizedError, withApiErrorHandling } from '../../src/lib/server/api-auth'

const ROUTE = '/api/issues/report'

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
})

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

  it('no escribe en el log los parámetros de una consulta que falla', async () => {
    await withApiErrorHandling(ROUTE, async () => {
      throw new DrizzleQueryError(
        'select * from users where email = ?',
        ['ana@example.com'],
        new Error('database is locked'),
      )
    })

    const logged = consoleError.mock.calls.flat().map(String).join(' ')
    expect(logged).toContain('database is locked')
    expect(logged).not.toContain('ana@example.com')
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
