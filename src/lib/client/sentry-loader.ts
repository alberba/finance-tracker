/**
 * The client Sentry SDK (over 150 kB) is not part of startup: it loads once
 * the page has loaded and the browser is idle (`sentry.client.deferred.js`),
 * or sooner, the first time there is something to report.
 *
 * Importing `sentry.client.config.js` runs `Sentry.init`; the module is
 * evaluated once, however many callers ask. Tests never initialize it: before
 * this loader only the page entry did, and a test must not send events.
 */
export type SentryClient = Pick<typeof import('@sentry/browser'), 'captureException' | 'withScope'>

let loading: Promise<SentryClient> | undefined

export function loadSentry(): Promise<SentryClient> {
  loading ??=
    import.meta.env.MODE === 'test'
      ? import('@sentry/browser')
      : import('../../../sentry.client.config.js')
  return loading
}
