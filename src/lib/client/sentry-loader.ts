/**
 * The client Sentry SDK (over 150 kB) is not part of startup: it loads once
 * the page has loaded and the browser is idle (`sentry.client.deferred.js`),
 * or sooner, the first time there is something to report.
 *
 * Importing `sentry.client.config.js` runs `Sentry.init`; the module is
 * evaluated once, however many callers ask. The dev server, Vitest and any
 * build opened on this machine (E2E, `local:up:prod`) get `undefined` and never
 * load it: their failures must not mix with production's.
 */
import { isLoopbackHost } from '../loopback-host'

export type SentryClient = Pick<typeof import('@sentry/browser'), 'captureException' | 'withScope'>

let loading: Promise<SentryClient> | undefined

export async function loadSentry(): Promise<SentryClient | undefined> {
  if (import.meta.env.DEV || isLoopbackHost(globalThis.location?.hostname)) return undefined
  loading ??= import('../../../sentry.client.config.js')
  return loading
}
