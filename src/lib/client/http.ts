/**
 * Outbound HTTP of the client as a service (ADR-0006).
 *
 * Every client module that talks to `/api/**` receives the request function
 * through this service instead of importing `fetch` or taking a `fetchImpl`
 * parameter, so tests provide a fake layer and the client runtime owns the real
 * one. The two failures a browser request can have before the response exists
 * are typed here: no network, and a body that is not JSON.
 */

import { Context, Data, Effect } from 'effect'

import { isDemoMode } from '../../scripts/demo-mode'

/** The request never produced a response (`fetch` rejected). */
export class ClientNetworkError extends Data.TaggedError('ClientNetworkError')<{
  readonly cause: unknown
}> {}

/** The response arrived, but its body is not parseable JSON. */
export class ClientJsonError extends Data.TaggedError('ClientJsonError')<{
  readonly cause: unknown
}> {}

export class ClientHttp extends Context.Service<ClientHttp, { readonly request: typeof fetch }>()(
  'finance/client/ClientHttp',
) {}

/** The demo has no server: whoever opens it may be signed in, and `/api/**` is their own account. */
export const sendRequest = (
  input: string,
  init?: RequestInit,
): Effect.Effect<Response, ClientNetworkError, ClientHttp> =>
  Effect.gen(function* () {
    if (isDemoMode()) {
      return yield* Effect.fail(new ClientNetworkError({ cause: new Error('Modo demo') }))
    }
    const http = yield* ClientHttp
    // Call the request as a free function: invoking it as `http.request(...)`
    // makes the service object its `this`, and the browser's `fetch` rejects
    // that with an "Illegal invocation" TypeError.
    const request = http.request
    return yield* Effect.tryPromise({
      try: () => request(input, init),
      catch: (cause) => new ClientNetworkError({ cause }),
    })
  })

/**
 * How long a sync request may go without receiving anything. It counts silence, not the
 * total: a full download on a slow phone takes longer, but it never stops arriving. The
 * server answers 20,000 movements in 0.2 s and is busy for 1.5 s while importing them; the
 * rest is for the network. Nothing arrives while the body goes up, so each KB adds a second:
 * a batch may carry hundreds of KB (closes with many instruments), and one cut short is sent
 * whole again.
 * `AppShell.astro` repeats it for the request it starts from the `<head>`.
 */
const SILENCE_LIMIT_MS = 30_000
/** A backup of 20,000 movements takes 3.5 MB: at a second per KB, a hung server would hold it an hour. */
const MAX_UPLOAD_MS = 300_000

/**
 * `sendRequest` for what cannot wait forever: the sync, which holds a lock across tabs, and the
 * session the app starts with. A server that accepts the request and never answers fails like a
 * lost network. The answer comes read whole.
 */
export const sendWithinSilence = (
  input: string,
  init?: RequestInit,
): Effect.Effect<Response, ClientNetworkError, ClientHttp> =>
  Effect.gen(function* () {
    const silence = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const heard = (uploadMs = 0) => {
      clearTimeout(timer)
      timer = setTimeout(() => silence.abort(), SILENCE_LIMIT_MS + uploadMs)
    }
    heard(typeof init?.body === 'string' ? Math.min(init.body.length, MAX_UPLOAD_MS) : 0)
    return yield* sendRequest(input, { ...init, signal: silence.signal }).pipe(
      Effect.flatMap((response) =>
        Effect.tryPromise({
          try: async () => {
            // A 304 may come with an empty body, and no `Response` can be built with both.
            if (!response.body || response.status === 304) return response
            const reader = response.body.getReader()
            const chunks: Uint8Array<ArrayBuffer>[] = []
            for (;;) {
              heard()
              const { done, value } = await reader.read()
              if (done) return new Response(new Blob(chunks), response)
              chunks.push(value)
            }
          },
          catch: (cause) => new ClientNetworkError({ cause }),
        }),
      ),
      Effect.ensuring(Effect.sync(() => clearTimeout(timer))),
    )
  })

/** Reads the response body as JSON, typed so a caller can classify it by itself. */
export const readJson = (response: Response): Effect.Effect<unknown, ClientJsonError> =>
  Effect.tryPromise({
    try: () => response.json() as Promise<unknown>,
    catch: (cause) => new ClientJsonError({ cause }),
  })
