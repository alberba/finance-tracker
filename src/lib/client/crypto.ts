/**
 * The per-user key database that older builds could create on a device. Nothing
 * writes it any more; logout still deletes it wherever it exists.
 */

import { Effect } from 'effect'

import { storageError } from './storage'
import type { ClientStorageError } from './storage'

function dbNameFor(userId: string): string {
  return `finance-tracker-keys:${userId}`
}

/** Deletes the per-user key database, permanently destroying the key (logout). */
export const wipeEncryptionKey = (userId: string): Effect.Effect<void, ClientStorageError> =>
  Effect.tryPromise({
    try: () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(dbNameFor(userId))
        request.onsuccess = () => resolve(undefined)
        request.onerror = () =>
          reject(request.error ?? new Error('No se pudo borrar la clave de cifrado.'))
        request.onblocked = () =>
          reject(new Error('Otra pestaña mantiene abierta la clave IndexedDB.'))
      }),
    catch: (cause) => storageError(cause, 'No se pudo borrar la clave de cifrado.'),
  })
