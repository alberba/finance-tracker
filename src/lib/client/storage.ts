/**
 * Local storage of the client as a service (ADR-0006).
 *
 * The per-user runtime opens the IndexedDB cache and the outbox once and keeps
 * them for the page's lifetime; `idb-cache.ts` and `outbox.ts` receive those
 * handles through this service instead of taking an `IDBDatabase` parameter.
 * A storage failure is a typed `ClientStorageError`, so a caller can tell a
 * full/blocked database apart from a rejected command.
 */

import { Context, Data, Effect } from 'effect'

export class ClientStorageError extends Data.TaggedError('ClientStorageError')<{
  readonly cause: unknown
  readonly message: string
}> {}

export interface ClientStorageHandles {
  readonly cache: IDBDatabase
  readonly outbox: IDBDatabase
}

export class ClientStorage extends Context.Service<ClientStorage, ClientStorageHandles>()(
  'finance/client/ClientStorage',
) {}

export const storageError = (cause: unknown, message: string): ClientStorageError =>
  new ClientStorageError({
    cause,
    // Keep our own explanation ("otra pestaña mantiene abierta…") when there is
    // one; the browser's (`DOMException`) is technical and in English.
    message:
      cause instanceof Error && !(cause instanceof DOMException) && cause.message
        ? cause.message
        : message,
  })

/** Runs one IndexedDB operation, typing any failure as a `ClientStorageError`. */
export const attemptStorage = <A>(
  message: string,
  run: () => Promise<A>,
): Effect.Effect<A, ClientStorageError> =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => storageError(cause, message),
  })

/** Resolves one IndexedDB request. */
export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Fallo en operación IndexedDB.'))
  })
}

/** Resolves when an IndexedDB transaction commits. */
export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Fallo en transacción IndexedDB.'))
    tx.onabort = () => reject(tx.error ?? new Error('Transacción IndexedDB abortada.'))
  })
}

/** Deletes a whole IndexedDB database; fails, instead of waiting, if another tab holds it open. */
export const deleteStorageDatabase = (
  name: string,
  messages: { readonly failed: string; readonly blocked: string },
): Effect.Effect<void, ClientStorageError> =>
  attemptStorage(messages.failed, () => {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name)
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error ?? new Error(messages.failed))
      request.onblocked = () => reject(new Error(messages.blocked))
    })
  })
