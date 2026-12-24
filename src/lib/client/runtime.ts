/**
 * Client execution point (ADR-0006).
 *
 * Vue event handlers, Pinia actions and the startup scripts run their effects
 * here. This is the only place on the client that calls `Effect.runPromise`
 * (or `runPromiseExit`, for the Web Locks holder); the modules under
 * `src/lib/client` return `Effect<A, E, R>` and never a `Promise` across
 * their own boundary (#625). On the sync path only store actions run
 * effects, through the sync store's runner (`runEffect`/`runIntention`).
 *
 * One runtime per signed-in user owns the HTTP layer and the local storage
 * handles (cache + outbox) for the page's lifetime. It is assembled with
 * `Effect.provideService` instead of `ManagedRuntime` + `Layer` on purpose:
 * the client only ever needs these two services, and keeping the layer
 * machinery out of the bundle saves the startup budget (ADR-0006).
 */

import { Context, Effect, Exit } from 'effect'

import { ClientHttp } from './http'
import { openIdbCache } from './idb-cache'
import { openOutbox } from './outbox'
import { ClientStorage } from './storage'

export type ClientRuntimeServices = ClientHttp | ClientStorage

export interface ClientRuntime {
  readonly run: <A, E>(effect: Effect.Effect<A, E, ClientRuntimeServices>) => Promise<A>
  readonly dispose: () => Promise<void>
}

export const createClientRuntime = async (
  userId: string,
  /** Another tab deleted or upgraded a database: this runtime cannot store anything any more. */
  onStorageLost: () => void = () => {},
  request: typeof fetch = fetch,
): Promise<ClientRuntime> => {
  const open: IDBDatabase[] = []
  const close = () => open.forEach((database) => database.close())
  // Each one is watched as soon as it opens: it can be lost while the other is still opening.
  const watched = (database: IDBDatabase) => {
    open.push(database)
    database.addEventListener('versionchange', () => {
      close()
      onStorageLost()
    })
    return database
  }
  // Both databases open at once: on a first visit each one is created and
  // upgraded, and the startup waits for the slower one, not for the sum.
  const [cache, outbox] = await Promise.allSettled([
    Effect.runPromise(openIdbCache(userId)).then(watched),
    Effect.runPromise(openOutbox(userId)).then(watched),
  ])
  if (cache.status === 'rejected' || outbox.status === 'rejected') {
    close()
    throw cache.status === 'rejected' ? cache.reason : (outbox as PromiseRejectedResult).reason
  }
  const storage = { cache: cache.value, outbox: outbox.value }

  return {
    run: (effect) =>
      Effect.runPromise(
        effect.pipe(
          Effect.provideService(ClientStorage, storage),
          Effect.provideService(ClientHttp, { request }),
        ),
      ),
    dispose: async () => close(),
  }
}

/**
 * Runs an effect that only needs the HTTP layer. Session lookups and the
 * wrappers in `src/services` use it: they run before (or without) an
 * authenticated per-user runtime.
 */
export const runClientHttp = <A, E>(
  effect: Effect.Effect<A, E, ClientHttp>,
  request: typeof fetch = fetch,
): Promise<A> => Effect.runPromise(Effect.provideService(effect, ClientHttp, { request }))

/**
 * Runs an effect that needs no service from the per-user runtime: the wipe
 * on logout (its databases are opened just to be deleted, after the runtime
 * was disposed) and, from the sync store's runner, an intention effect when
 * no authenticated runtime exists yet (the store primitives then answer
 * with their not-ready value without touching storage). Only store actions
 * go through here on the sync path (#625).
 */
export const runDetachedEffect = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(effect)

/**
 * Runs an effect to an `Exit` inside a `Promise`-only holder (the Web Locks
 * callback in `sync-connection.ts`), replaying the typed channel afterwards.
 * This file stays the one place on the client that turns effects into
 * promises; the lock adapter only hands the program over.
 */
export const runEffectExit = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  context: Context.Context<R>,
): Promise<Exit.Exit<A, E>> => Effect.runPromiseExit(Effect.provideContext(effect, context))
