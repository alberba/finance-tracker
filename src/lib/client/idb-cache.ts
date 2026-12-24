/**
 * IndexedDB-backed local cache, keyed per authenticated identity.
 *
 * Cache of the sync path, for authenticated identities and for the local
 * demo identity (`demo`, #606). One database per `userId`, one object store per
 * `SyncEntityType` (see `src/lib/server/sync/command-schemas.ts`, imported
 * here read-only so the entity list can never drift from the server
 * contract), plus a small `__meta` store for the sync revision cursor and
 * the `user_settings` singleton.
 *
 * This module is intentionally dumb storage — no network calls, no
 * conflict logic. `src/stores/sync.ts` owns the sync loop and decides what
 * goes in/out of here. Every operation is an `Effect` over `ClientStorage`
 * (ADR-0006), so nothing here crosses a `Promise` boundary.
 */

import { Effect } from 'effect'

import { newId } from './ids'
import { parseCachedReadModel, READ_MODEL_SHAPE_VERSION } from './sync-read-model'
import type { SyncBootstrap } from './state-projection'
import { attemptStorage, ClientStorage, type ClientStorageError } from './storage'

import {
  READ_MODEL_ENTITY_TYPES,
  SYNC_ENTITY_TYPES,
  type ReadModelEntityType,
  type SyncEntityType,
} from '../server/sync/command-schemas'

const DB_VERSION = 3
const META_STORE = '__meta'
const REVISION_KEY = 'revision'
const SETTINGS_KEY = 'settings'
const BOOTSTRAP_KEY = 'bootstrap'
const SHAPE_VERSION_KEY = 'readModelShapeVersion'

export interface CachedEntity {
  id: string
  [key: string]: unknown
}

function dbNameFor(userId: string): string {
  return `finance-tracker-cache:${userId}`
}

/** Opens (creating/upgrading if needed) the per-user cache database. */
export const openIdbCache = (userId: string): Effect.Effect<IDBDatabase, ClientStorageError> =>
  attemptStorage('No se pudo abrir la caché IndexedDB.', () => {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(dbNameFor(userId), DB_VERSION)

      request.onupgradeneeded = () => {
        const db = request.result
        for (const entityType of READ_MODEL_ENTITY_TYPES) {
          if (!db.objectStoreNames.contains(entityType)) {
            db.createObjectStore(entityType, { keyPath: 'id' })
          }
        }
        if (!db.objectStoreNames.contains(META_STORE)) {
          db.createObjectStore(META_STORE, { keyPath: 'key' })
        }
      }

      request.onsuccess = () => {
        const db = request.result
        // Another tab signs out or upgrades: yield instead of blocking it.
        db.onversionchange = () => db.close()
        resolve(db)
      }
      request.onerror = () =>
        reject(request.error ?? new Error('No se pudo abrir la caché IndexedDB.'))
    })
  })

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Fallo en operación IndexedDB.'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Fallo en transacción IndexedDB.'))
    tx.onabort = () => reject(tx.error ?? new Error('Transacción IndexedDB abortada.'))
  })
}

const withCache = <A>(
  message: string,
  run: (db: IDBDatabase) => Promise<A>,
): Effect.Effect<A, ClientStorageError, ClientStorage> =>
  Effect.gen(function* () {
    const { cache } = yield* ClientStorage
    return yield* attemptStorage(message, () => run(cache))
  })

/** Returns every cached record for one entity type. */
export const getAllEntities = <T extends CachedEntity = CachedEntity>(
  entityType: ReadModelEntityType,
): Effect.Effect<T[], ClientStorageError, ClientStorage> =>
  withCache('No se pudo leer la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readonly')
    const store = tx.objectStore(entityType)
    const result = await requestToPromise(store.getAll() as IDBRequest<T[]>)
    await txDone(tx)
    return result
  })

/** Returns one cached record by id, or `undefined` if absent. */
export const getEntity = <T extends CachedEntity = CachedEntity>(
  entityType: ReadModelEntityType,
  id: string,
): Effect.Effect<T | undefined, ClientStorageError, ClientStorage> =>
  withCache('No se pudo leer la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readonly')
    const store = tx.objectStore(entityType)
    const result = await requestToPromise(store.get(id) as IDBRequest<T | undefined>)
    await txDone(tx)
    return result
  })

/** Upserts one record. */
export const putEntity = (
  entityType: ReadModelEntityType,
  entity: CachedEntity,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo escribir en la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readwrite')
    tx.objectStore(entityType).put(entity)
    await txDone(tx)
  })

/** Upserts many records for one entity type in a single transaction. */
export const putEntities = (
  entityType: ReadModelEntityType,
  entities: CachedEntity[],
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo escribir en la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readwrite')
    const store = tx.objectStore(entityType)
    for (const entity of entities) {
      store.put(entity)
    }
    await txDone(tx)
  })

/** Replaces every cached record for one entity type (bootstrap/full refresh). */
export const replaceEntities = (
  entityType: ReadModelEntityType,
  entities: CachedEntity[],
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo reemplazar la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readwrite')
    const store = tx.objectStore(entityType)
    store.clear()
    for (const entity of entities) {
      store.put(entity)
    }
    await txDone(tx)
  })

/** Removes one record by id. No-op if absent. */
export const removeEntity = (
  entityType: ReadModelEntityType,
  id: string,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo borrar de la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readwrite')
    tx.objectStore(entityType).delete(id)
    await txDone(tx)
  })

/** Clears every record for one entity type. */
export const clearEntityStore = (
  entityType: ReadModelEntityType,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo limpiar la caché IndexedDB.', async (db) => {
    const tx = db.transaction(entityType, 'readwrite')
    tx.objectStore(entityType).clear()
    await txDone(tx)
  })

/** Reads the last-applied `/api/changes` revision cursor, defaulting to 0. */
export const getRevision = (): Effect.Effect<number, ClientStorageError, ClientStorage> =>
  withCache('No se pudo leer la revisión de la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readonly')
    const row = await requestToPromise(
      tx.objectStore(META_STORE).get(REVISION_KEY) as IDBRequest<
        { key: string; value: number } | undefined
      >,
    )
    await txDone(tx)
    return row?.value ?? 0
  })

/** Persists the sync revision cursor. */
export const setRevision = (
  revision: number,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo guardar la revisión de la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readwrite')
    tx.objectStore(META_STORE).put({ key: REVISION_KEY, value: revision })
    await txDone(tx)
  })

/** Reads the cached `user_settings` singleton, or `null` if never bootstrapped. */
export const getCachedSettings = <T = unknown>(): Effect.Effect<
  T | null,
  ClientStorageError,
  ClientStorage
> =>
  withCache('No se pudo leer los ajustes de la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readonly')
    const row = await requestToPromise(
      tx.objectStore(META_STORE).get(SETTINGS_KEY) as IDBRequest<
        { key: string; value: T } | undefined
      >,
    )
    await txDone(tx)
    return row?.value ?? null
  })

/** Persists the `user_settings` singleton. */
export const setCachedSettings = <T = unknown>(
  settings: T,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudieron guardar los ajustes en la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readwrite')
    tx.objectStore(META_STORE).put({ key: SETTINGS_KEY, value: settings })
    await txDone(tx)
  })

export const getCachedBootstrap = <T = unknown>(): Effect.Effect<
  T | null,
  ClientStorageError,
  ClientStorage
> =>
  withCache('No se pudo leer el bootstrap de la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readonly')
    const row = await requestToPromise(
      tx.objectStore(META_STORE).get(BOOTSTRAP_KEY) as IDBRequest<
        { key: string; value: T } | undefined
      >,
    )
    await txDone(tx)
    return row?.value ?? null
  })

export const setCachedBootstrap = <T = unknown>(
  bootstrap: T,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo guardar el bootstrap en la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readwrite')
    tx.objectStore(META_STORE).put({ key: BOOTSTRAP_KEY, value: bootstrap })
    await txDone(tx)
  })

/** Reads the shape version of the stored read model, or `null` when none was stamped. */
export const getReadModelShapeVersion = (): Effect.Effect<
  number | null,
  ClientStorageError,
  ClientStorage
> =>
  withCache('No se pudo leer la versión de la caché.', async (db) => {
    const tx = db.transaction(META_STORE, 'readonly')
    const row = await requestToPromise(
      tx.objectStore(META_STORE).get(SHAPE_VERSION_KEY) as IDBRequest<
        { key: string; value: number } | undefined
      >,
    )
    await txDone(tx)
    return typeof row?.value === 'number' ? row.value : null
  })

/**
 * Discards the stored read model whole — bootstrap, settings, revision and
 * every per-entity store (#620) — so the next sync is a full one. The
 * command queue lives in its own database and is never touched here.
 */
export const discardReadModelCache = (): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withCache('No se pudo descartar la caché antigua.', async (db) => {
    const tx = db.transaction([...READ_MODEL_ENTITY_TYPES, META_STORE], 'readwrite')
    for (const entityType of READ_MODEL_ENTITY_TYPES) {
      tx.objectStore(entityType).clear()
    }
    const meta = tx.objectStore(META_STORE)
    meta.delete(BOOTSTRAP_KEY)
    meta.delete(SETTINGS_KEY)
    meta.delete(REVISION_KEY)
    meta.delete(SHAPE_VERSION_KEY)
    await txDone(tx)
  })

/** The cached read model and the bootstrap `ETag` it is a faithful copy of, if any. */
export interface CachedReadModel {
  readonly model: SyncBootstrap
  readonly etag: string | null
}

interface BootstrapRow {
  key: string
  value: SyncBootstrap
  etag?: string | null
  decodedBy?: string
}

/** The cursor of the stored model. It may be ahead of the revision written inside the model. */
interface RevisionRow {
  key: string
  value: number
  /** Which save wrote the model this cursor belongs to. */
  savedAs?: string
}

/** Models this tab stored without an `ETag`, by the save that wrote them. */
const savedAs = new WeakMap<SyncBootstrap, string>()

/**
 * The build that decoded the rows, by this chunk's hashed name (a change in the
 * decoders renames it too). A model decoded by another build is validated again and
 * still paints the first screen, but its `ETag` is not offered to the server, so the next full
 * read decodes everything again with the current code.
 */
const DECODER_BUILD = import.meta.url

/**
 * Loads the cached read model through the same per-entity decoders the
 * network enters by (#620). A cache from another shape version, or one
 * whose rows no longer decode, is discarded (the outbox keeps its queue)
 * and `null` is returned so startup falls through to a full sync.
 */
export const loadCachedReadModel = (): Effect.Effect<
  CachedReadModel | null,
  ClientStorageError,
  ClientStorage
> =>
  Effect.gen(function* () {
    // One transaction: another tab must not swap the model between its rows and its ETag.
    const cached = yield* withCache('No se pudo leer el bootstrap de la caché.', async (db) => {
      const meta = db.transaction(META_STORE, 'readonly').objectStore(META_STORE)
      const [bootstrap, revision, shape] = await Promise.all([
        requestToPromise(meta.get(BOOTSTRAP_KEY) as IDBRequest<BootstrapRow | undefined>),
        requestToPromise(meta.get(REVISION_KEY) as IDBRequest<RevisionRow | undefined>),
        requestToPromise(meta.get(SHAPE_VERSION_KEY) as IDBRequest<{ value: number } | undefined>),
      ])
      return { bootstrap, revision: revision?.value, shapeVersion: shape?.value }
    })
    if (!cached.bootstrap?.value) return null
    if (cached.shapeVersion !== READ_MODEL_SHAPE_VERSION) {
      yield* discardReadModelCache()
      return null
    }
    try {
      const { value, etag, decodedBy } = cached.bootstrap
      const sameBuild = decodedBy === DECODER_BUILD
      // This very code already validated it before storing it, and doing it again
      // is the longest task of a returning visit. In development the chunk's name
      // does not follow its content, so there it proves nothing.
      const model = sameBuild && import.meta.env.PROD ? value : parseCachedReadModel(value)
      return {
        model: { ...model, revision: cached.revision ?? model.revision },
        etag: sameBuild ? (etag ?? null) : null,
      }
    } catch {
      yield* discardReadModelCache()
      return null
    }
  })

/** Deletes the entire per-user cache database (logout / "empezar de cero"). */
export const wipeIdbCache = (userId: string): Effect.Effect<void, ClientStorageError> =>
  attemptStorage('No se pudo borrar la caché IndexedDB.', () => {
    return new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbNameFor(userId))
      request.onsuccess = () => resolve()
      request.onerror = () =>
        reject(request.error ?? new Error('No se pudo borrar la caché IndexedDB.'))
      request.onblocked = () =>
        reject(new Error('Otra pestaña mantiene abierta la caché IndexedDB.'))
    })
  })

/**
 * The complete projection and its cursor commit together, including after a crash.
 * Another tab may already have stored a newer revision: that one wins and is returned,
 * so a stale tab can never roll the shared cache back.
 *
 * `etag` names the server's bootstrap this model is an exact copy of; a model with
 * anything folded in afterwards is saved without one. The per-entity stores are only
 * emptied: nothing reads them, and filling them wrote every row a second time.
 */
export const saveReadModel = (
  model: SyncBootstrap,
  etag: string | null = null,
): Effect.Effect<SyncBootstrap, ClientStorageError, ClientStorage> =>
  withCache('No se pudo guardar el modelo en la caché.', async (db) => {
    const tx = db.transaction([...READ_MODEL_ENTITY_TYPES, META_STORE], 'readwrite')
    const done = txDone(tx)
    const meta = tx.objectStore(META_STORE)
    const save = newId()
    let stored = model
    const current = meta.get(BOOTSTRAP_KEY) as IDBRequest<BootstrapRow | undefined>
    const cursor = meta.get(REVISION_KEY) as IDBRequest<RevisionRow | undefined>
    cursor.onsuccess = () => {
      const cached = current.result?.value
      const revision = cursor.result?.value ?? 0
      if (cached && revision > model.revision) {
        stored = { ...cached, revision }
        return
      }
      for (const type of READ_MODEL_ENTITY_TYPES) {
        tx.objectStore(type).clear()
      }
      meta.put({ key: BOOTSTRAP_KEY, value: model, etag, decodedBy: DECODER_BUILD })
      meta.put({ key: SETTINGS_KEY, value: model.settings })
      meta.put({ key: REVISION_KEY, value: model.revision, savedAs: save })
      meta.put({ key: SHAPE_VERSION_KEY, value: READ_MODEL_SHAPE_VERSION })
    }
    await done
    if (stored === model && etag === null) savedAs.set(model, save)
    return stored
  })

/**
 * Moves the cursor of a model that already has every row up to `revision`, without writing the
 * model again. Only over this tab's own copy: another tab's may lack rows below that revision,
 * and nobody would ask for them again, so then the whole model is saved.
 */
export const advanceReadModel = (
  model: SyncBootstrap,
  revision: number,
): Effect.Effect<SyncBootstrap, ClientStorageError, ClientStorage> =>
  Effect.gen(function* () {
    const next = { ...model, revision }
    const save = savedAs.get(model)
    const advanced = yield* withCache('No se pudo guardar la revisión de la caché.', async (db) => {
      const tx = db.transaction(META_STORE, 'readwrite')
      const done = txDone(tx)
      const meta = tx.objectStore(META_STORE)
      let own = false
      const cursor = meta.get(REVISION_KEY) as IDBRequest<RevisionRow | undefined>
      cursor.onsuccess = () => {
        own = save !== undefined && cursor.result?.savedAs === save
        if (own) meta.put({ ...cursor.result, value: revision })
      }
      await done
      return own
    })
    if (!advanced) return yield* saveReadModel(next)
    savedAs.set(next, save!)
    return next
  })

export { SYNC_ENTITY_TYPES }
export type { ReadModelEntityType, SyncEntityType }
