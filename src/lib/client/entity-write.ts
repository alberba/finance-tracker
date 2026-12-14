/**
 * Entity writes: the one implementation behind every simple entity's
 * publish path (cuenta, categoría, suscripción, objetivo de ahorro, snapshot
 * de patrimonio, celda de presupuesto).
 *
 * Each `*-write.ts` module is an adapter: it says which collection the
 * entity lives in and which fields travel in its command. Everything else
 * happens here once:
 *
 * - the live read (the entity is re-read from the store at publish time,
 *   never from a stale snapshot held by the caller), including a second
 *   read after the adapter's async data build, so an entity deleted while
 *   its references settled publishes nothing;
 * - reference settling with ONE rule for every entity: a referenced id
 *   resolves through its in-flight create, its still-queued create, or its
 *   cached row — and when none of those knows it yet, the reference is
 *   unresolved and the write waits (`false` for live publishes, `null`
 *   from `settledId` for builders). Waiting for accounts was always the
 *   rule; categories used to fall back to the raw id from before ADR-0001
 *   made the client-minted id the server's own primary key, after which
 *   both references resolve or wait by the same logic. The one place that
 *   still never waits on a category is the movement form's resolver in
 *   `movement-template.ts`, which keeps its raw-id fallback explicitly.
 * - the boolean outcome: every publish here returns whether the command
 *   was queued (`syncCreate`/`syncUpdate`/`syncRemove` always could answer
 *   that; their declared `boolean | void` type and the `void` publishers
 *   that discarded it hid failures the stores now can surface). Callers
 *   that fire-and-forget simply ignore the boolean, as before.
 *
 * The deep verbs here sit on `command-mapping.ts`'s sync primitives, which
 * own queueing against confirmed rows and still-queued creates (an update
 * to a not-yet-created entity folds into its create). Movement writes are
 * not here: they carry generations and fingerprints (`movement-template`
 * + `movement-publication`); neither are durable intents (candidate
 * `intent-execution`).
 */

import { useFinancialStateStore } from '../../stores/financial-state'
import type { State } from '../../scripts/types'
import type { SyncEntityType } from '../server/sync/command-schemas'
import {
  resolveEntityId,
  syncCreate,
  syncRemove,
  syncUpdate,
  syncUpsertByKey,
  type EntityMatch,
} from './command-mapping'

type JsonRecord = Record<string, unknown>

/**
 * Resolves a referenced entity id to the id the server knows: waits for a
 * still-queued or in-flight create (so a referencing command never
 * overtakes its target's create in the queue), else the cached row's id.
 * `null` when the id is empty or nothing knows it yet — callers that
 * require the reference skip their write; callers with an optional
 * reference send `null`. One rule for every entity type (see header).
 */
export async function settledId(
  entityType: SyncEntityType,
  id: string | null,
): Promise<string | null> {
  if (!id) return null
  return resolveEntityId(entityType, id)
}

/** The live entity with this id in a collection, or `null` when it is gone. */
export function liveEntityById<T extends { id: string }>(
  entities: readonly T[],
  id: string,
): T | null {
  return entities.find((entity) => entity.id === id) ?? null
}

/**
 * What an entity adapter contributes: its server entity type, the live
 * collection it lives in, and how its command data is built from the live
 * entity (field picks and reference settling live in the adapter's
 * `buildData`; returning `null` means a required reference is unresolved
 * and the write waits).
 */
export interface EntityWriteAdapter<T extends { id: string }> {
  entityType: SyncEntityType
  collection: (state: State) => readonly T[]
  buildData: (entity: T) => Promise<JsonRecord | null>
}

/**
 * Publishes the live entity's current state as a create. `false` when the
 * entity is gone, its data cannot be built yet, or the queue refuses it.
 */
export async function publishEntityCreate<T extends { id: string }>(
  adapter: EntityWriteAdapter<T>,
  id: string,
): Promise<boolean> {
  const state = useFinancialStateStore().state
  const entity = liveEntityById(adapter.collection(state), id)
  if (!entity) return false
  const data = await adapter.buildData(entity)
  if (!data || !liveEntityById(adapter.collection(useFinancialStateStore().state), id))
    return false
  return syncCreate(adapter.entityType, id, data)
}

/**
 * Publishes the live entity's current state as an update (folding into its
 * still-queued create when it has not landed yet). Same `false` contract
 * as `publishEntityCreate`.
 */
export async function publishEntityUpdate<T extends { id: string }>(
  adapter: EntityWriteAdapter<T>,
  id: string,
): Promise<boolean> {
  const state = useFinancialStateStore().state
  const entity = liveEntityById(adapter.collection(state), id)
  if (!entity) return false
  const data = await adapter.buildData(entity)
  if (!data || !liveEntityById(adapter.collection(useFinancialStateStore().state), id))
    return false
  return syncUpdate(adapter.entityType, id, data)
}

/**
 * Publishes a create whose data the caller already built from the entity it
 * just committed (cuenta/categoría creation, where the caller holds the
 * object and no live re-read is wanted). `false` when the queue refuses it.
 */
export async function publishCreatedEntity(
  entityType: SyncEntityType,
  id: string,
  data: JsonRecord,
): Promise<boolean> {
  return syncCreate(entityType, id, data)
}

/**
 * Publishes one field patch on an entity, for intentions that carry their
 * own value instead of rebuilding from live state (a category's emoji, one
 * changed sort order). `false` when the queue refuses it.
 */
export async function publishEntityPatch(
  entityType: SyncEntityType,
  id: string,
  patch: JsonRecord,
): Promise<boolean> {
  return syncUpdate(entityType, id, patch)
}

/** Publishes an entity's removal. `false` when it could not be queued. */
export async function publishEntityRemove(
  entityType: SyncEntityType,
  id: string,
): Promise<boolean> {
  return syncRemove(entityType, id)
}

/**
 * Publishes an upsert addressed by a natural key instead of an id (celda de
 * presupuesto: categoría + año + mes), where `data` is the full create and
 * `updateData` only what an existing row accepts. `false` when refused.
 */
export async function publishEntityUpsertByKey(
  entityType: SyncEntityType,
  matches: EntityMatch,
  data: JsonRecord,
  updateData: JsonRecord,
): Promise<boolean> {
  return syncUpsertByKey(entityType, matches, data, updateData)
}
