import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useDataStore } from '../../src/stores/data'

/**
 * Plain `node` environment (repo-wide vitest config, no jsdom dependency) —
 * `useToast()`/`window.location.reload` are stubbed manually just enough for
 * `showToast`'s `document.getElementById` early-return and the reload spy.
 */
function stubDom(): { reload: ReturnType<typeof vi.fn> } {
  vi.stubGlobal('document', { getElementById: () => null })
  const reload = vi.fn()
  vi.stubGlobal('window', { location: { reload } })
  return { reload }
}

function mockFetchOnce(response: { status: number; body: unknown }): void {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: () => Promise.resolve(response.body),
    }),
  )
}

describe("useDataStore — 'empezar de cero' (#605: la inicialización vive aquí)", () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('startFresh() posts to the initialize endpoint and reloads on success', async () => {
    mockFetchOnce({ status: 201, body: { ok: true, alreadyInitialized: false } })
    const { reload } = stubDom()

    await useDataStore().startFresh()

    expect(fetch).toHaveBeenCalledWith(
      '/api/state/initialize',
      expect.objectContaining({ method: 'POST' }),
    )
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('startFresh() does not reload when the server refuses (401)', async () => {
    mockFetchOnce({ status: 401, body: { ok: false, error: 'Se requiere autenticación.' } })
    const { reload } = stubDom()

    await useDataStore().startFresh()

    expect(reload).not.toHaveBeenCalled()
  })

  it('startFresh() does not reload when the network fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network down')))
    const { reload } = stubDom()

    await useDataStore().startFresh()

    expect(reload).not.toHaveBeenCalled()
  })
})
