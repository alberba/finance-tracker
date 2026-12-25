import * as browser from '@sentry/browser'
import { afterEach, expect, it, vi } from 'vitest'
import { sentryServerOptions } from '../../src/lib/server/sentry-options'

const astro = vi.hoisted(() => ({
  init: vi.fn(),
  browserTracingIntegration: vi.fn(),
  captureException: vi.fn(),
  withScope: vi.fn(),
}))
vi.mock('@sentry/astro', () => astro)

afterEach(async () => {
  await browser.close()
  vi.unstubAllGlobals()
})

async function clientDataCollection() {
  await import('../../sentry.client.config.js')
  return astro.init.mock.calls[0][0].dataCollection
}

for (const [side, dataCollection] of [
  ['browser', clientDataCollection],
  ['server', async () => sentryServerOptions(undefined).dataCollection],
] as const) {
  it(`the ${side} settings send no invitation or token from the page address`, async () => {
    const location = new URL(
      'https://app.test/login?invitation=private-place&token=private-link&ref=visible',
    )
    vi.stubGlobal('window', globalThis)
    vi.stubGlobal('location', location)
    vi.stubGlobal('document', { referrer: '', location })
    const sent: (string | undefined)[] = []
    browser.init({
      dsn: 'https://key@o1.ingest.de.sentry.io/1',
      dataCollection: await dataCollection(),
      defaultIntegrations: false,
      integrations: [browser.httpContextIntegration()],
      beforeSend: (event) => {
        sent.push(event.request?.url)
        return null
      },
    })

    browser.captureException(new Error('Fallo'))
    await browser.flush(500)

    expect(sent).toEqual([expect.stringContaining('ref=visible')])
    expect(sent[0]).not.toContain('private-')
  })
}
