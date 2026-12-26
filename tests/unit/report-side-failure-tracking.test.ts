import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Se mockea el SDK para que el real nunca se cargue: lo que se fija aquí es lo
// que sale hacia Sentry y cuándo se inicializa en el destino Node.
const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  withScope: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn(),
}))

vi.mock('@sentry/node', () => sentry)

const setTag = vi.fn()
const setFingerprint = vi.fn()

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  sentry.withScope.mockImplementation(
    (
      handler: (scope: { setTag: typeof setTag; setFingerprint: typeof setFingerprint }) => void,
    ) => {
      // El scope expone solo setTag y setFingerprint: cualquier otro adjunto reventaría el test.
      handler({ setTag, setFingerprint })
    },
  )
})

async function loadTracking() {
  return import('../../src/lib/server/error-tracking')
}

describe('reportReportSideFailure', () => {
  it('manda un evento con mensaje fijo y solo la fase y el motivo como tags', async () => {
    const { reportReportSideFailure } = await loadTracking()

    reportReportSideFailure({ stage: 'track', reason: 'http-401' })

    expect(setTag.mock.calls).toEqual([
      ['report.stage', 'track'],
      ['report.reason', 'http-401'],
    ])
    expect(sentry.captureMessage).toHaveBeenCalledTimes(1)
    expect(sentry.captureMessage).toHaveBeenCalledWith(
      'Fallo auxiliar del reporte web (track: http-401)',
      'warning',
    )
  })
})

describe('initServerErrorTracking', () => {
  // Se inicializa una vez por módulo: cada caso parte de uno sin inicializar.
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('DEV', false)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('con DSN inicializa una sola vez, aunque se llame en cada petición', async () => {
    const { initServerErrorTracking } = await loadTracking()
    const env = {
      SENTRY_DSN: 'https://clave@sentry.example/1',
      BETTER_AUTH_URL: 'https://app.example.test',
    }

    initServerErrorTracking(env)
    initServerErrorTracking(env)

    expect(sentry.init).toHaveBeenCalledTimes(1)
    expect(sentry.init.mock.calls[0]?.[0]).toMatchObject({
      dsn: 'https://clave@sentry.example/1',
      dataCollection: { userInfo: false, cookies: false, httpBodies: [] },
    })
  })

  it('en local no se inicializa aunque el entorno traiga un DSN', async () => {
    const { initServerErrorTracking } = await loadTracking()

    initServerErrorTracking({
      SENTRY_DSN: 'https://clave@sentry.example/1',
      BETTER_AUTH_URL: 'http://localhost:4321',
    })

    expect(sentry.init).not.toHaveBeenCalled()
  })

  it('con un BETTER_AUTH_URL mal escrito se inicializa, sin tumbar la petición', async () => {
    const { initServerErrorTracking } = await loadTracking()

    initServerErrorTracking({
      SENTRY_DSN: 'https://clave@sentry.example/1',
      BETTER_AUTH_URL: 'app.example.test:443',
    })

    expect(sentry.init).toHaveBeenCalledTimes(1)
  })
})
