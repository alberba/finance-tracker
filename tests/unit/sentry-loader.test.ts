import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Importar la configuración real inicia el SDK con la dirección de producción.
const sentry = vi.hoisted(() => ({ captureException: vi.fn(), withScope: vi.fn() }))
vi.mock('../../sentry.client.config.js', () => sentry)

import { loadSentry } from '../../src/lib/client/sentry-loader'

beforeEach(() => {
  vi.stubEnv('DEV', false)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

function openAt(url: string) {
  vi.stubGlobal('location', new URL(url))
}

it.each(['http://localhost:4321/', 'http://127.0.0.1:4321/', 'http://[::1]:4321/'])(
  'una compilación abierta en %s no carga Sentry',
  async (url) => {
    openAt(url)
    expect(await loadSentry()).toBeUndefined()
  },
)

it.each([
  'https://finanzas.example.test/',
  'http://100.64.0.1:4321/',
  'https://localhost.example.test/',
])('producción abierta en %s carga Sentry', async (url) => {
  openAt(url)
  expect((await loadSentry())?.captureException).toBe(sentry.captureException)
})

it('el servidor de desarrollo no carga Sentry aunque se abra por la IP de la red', async () => {
  vi.stubEnv('DEV', true)
  openAt('http://192.168.1.20:4321/')
  expect(await loadSentry()).toBeUndefined()
})
