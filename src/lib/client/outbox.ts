/**
 * Persistent, ordered client outbox mirroring `POST /api/sync`'s
 * command contract exactly — it validates every enqueued command against
 * the same `syncCommandSchema` the server uses
 * (`src/lib/server/sync/command-schemas.ts`, imported read-only), so a
 * malformed command is rejected locally instead of round-tripping to the
 * server to find out.
 *
 * One IndexedDB database per `userId`, a single `commands` object store
 * keyed by an auto-incrementing `seq` (defines FIFO replay order). Entries
 * are removed only once the server has confirmed them (`acknowledge`) —
 * the queue survives reloads/offline periods by design.
 *
 * Every operation is an `Effect` over `ClientStorage` (ADR-0006): the store
 * owns the handles, this module owns the queue, and a rejected command is a
 * typed `InvalidCommandError` instead of an untyped throw.
 */

import { Data, Effect } from 'effect'

import {
  NATURAL_KEYS,
  entityCreatePayloadSchemas,
  entityUpdateSchemas,
  syncCommandSchema,
  type SyncCommandInput,
  type SyncEntityType,
} from '../server/sync/command-schemas'
import { safeParse } from '../schema'
import { applyBalanceChanges, type BalanceChange } from '../wealth-snapshots'
import { ClientStorage, storageError, type ClientStorageError } from './storage'

export const OUTBOX_DB_VERSION = 3
const STORE = 'commands'
/**
 * Persisted publication generation per movement (#489), in the same database
 * as the queue so a command and the generation it advances commit in one
 * IndexedDB transaction — the cross-tab exclusion that a page-local lock
 * cannot provide.
 */
export const MOVEMENT_PUBLICATIONS_STORE = 'movementPublications'
/**
 * Durable intent headers and their per-step progress (#490). They live beside
 * `commands` in the same per-user database so accepting an intent, publishing
 * its commands and advancing its progress can commit in one IndexedDB
 * transaction. `commands` stays byte-compatible with `/api/sync`: intent
 * metadata only ever rides on the queue entry, never inside the command body.
 */
export const INTENTS_STORE = 'intents'
export const INTENT_PROGRESS_STORE = 'intentProgress'
export const COMMANDS_STORE = STORE
/**
 * Key of the versions this device's own edits have taken a row through (`OwnEdits`), written with
 * the confirmation that proves them. Among the publications, which are only read by movement id: a
 * store of its own would raise the version of the database, and a page of an earlier build, which
 * the service worker may still open, could not open the queue.
 */
export const ownEditsId = (entityType: string, entityId: string): string =>
  `${OWN_EDITS_PREFIX}${entityType}:${entityId}`
const OWN_EDITS_PREFIX = 'ownEdits:'

/**
 * Client-only provenance of a queued command. It never travels to the server:
 * `POST /api/sync` sends `entry.command`, not the whole entry. The queue uses
 * it to re-evaluate a link-owned command on conflict instead of rebasing a
 * stale snapshot (ADR 0003 stays untouched for every other command).
 */
export interface OutboxPublication {
  movementId: string
  origin: 'instrumentLink'
  /** Generation the command was published at. */
  generation: number
  /** Local instrument id the link targets. */
  instrumentId: string
}

/** Client-only: what the queue needs to know of an edit if it conflicts. */
export interface EditContext {
  /**
   * What this edit's fields held when the person made it, named as in its patch. Tells
   * whether a conflict was over the same thing or over another field.
   */
  seen?: Record<string, unknown>
  /**
   * The app made this edit, not the person: a conflict drops it, and the app works it out again
   * from what the other device left. Its `seen` is the whole row, not only the edited fields.
   * On an intent's command, whose conflicts its owner solves, it means that a refusal loses
   * nothing the person wrote.
   */
  automatic?: true
  /**
   * It is on its way again over a newer version: whether it replaces what another device did or
   * only goes with it. Said once the server takes it, by whichever tab or page sends it.
   */
  reapplied?: 'replaced' | 'combined'
}

/** The context an entry keeps when its command is written again. */
export const editContextOf = ({ seen, automatic, reapplied }: EditContext): EditContext => ({
  ...(seen ? { seen } : {}),
  ...(automatic ? { automatic } : {}),
  ...(reapplied ? { reapplied } : {}),
})

export interface OutboxEntry extends EditContext {
  seq: number
  command: SyncCommandInput
  enqueuedAt: string
  attempts: number
  lastError?: string
  /**
   * When a tab first claimed this entry to send it, written in the claiming
   * transaction. It stays after a failed send, even one that never reached the
   * network: from here nobody can tell the two apart. Ask `mayHaveLeft`.
   */
  sentAt?: string
  publication?: OutboxPublication
  /**
   * Client-only link from a queued command to the durable intent step that
   * owns it (#490). `POST /api/sync` only ever sends `entry.command`, so the
   * wire contract is untouched.
   */
  intent?: OutboxIntentRef
  /** Client-only: this edit goes with an `onlyIfMissing` create, and is dropped if that did nothing. */
  onlyIfCreated?: boolean
  /** Client-only: a restore came after it was queued, so what the server had applied may be gone. */
  beforeRestore?: true
}

/**
 * Whether the server may already have applied this entry. If so its content is
 * frozen: nothing folds into it or withdraws it, and a later change travels
 * behind as its own command. `attempts` covers entries queued by a build that
 * did not write `sentAt`. Only conclusive inside the transaction that acts on it.
 */
export const mayHaveLeft = (entry: OutboxEntry): boolean =>
  entry.sentAt !== undefined || entry.attempts > 0

/**
 * Whether the queue may move this command to a newer version as it is. One that belongs to a link
 * or an intent is rebuilt by its owner from the current row instead.
 */
export const isRebasable = (entry: OutboxEntry): boolean => !entry.intent && !entry.publication

/**
 * The version a row has when its `create` is applied: what a person who changes a row they have
 * just added is looking at. If another device got there first, it conflicts and is rebased.
 */
export const CREATED_VERSION = 1

/** The intent step a queued command belongs to. */
export interface OutboxIntentRef {
  intentId: string
  step: string
}

/**
 * `Omit<SyncCommandInput, "commandId">` on its own collapses the
 * discriminated union (built-in `Omit` isn't distributive over unions), so
 * this is written as an explicit distributive conditional type instead —
 * it preserves each of the five command shapes with `commandId` made
 * optional, which is what `enqueue`/`enqueueCommand` callers need.
 */
export type OutboxCommandInput = SyncCommandInput extends infer T
  ? T extends SyncCommandInput
    ? Omit<T, 'commandId'> & { commandId?: string }
    : never
  : never

function dbNameFor(userId: string): string {
  return `finance-tracker-outbox:${userId}`
}

/** Opens (creating/upgrading if needed) the per-user outbox database. */
export const openOutbox = (userId: string): Effect.Effect<IDBDatabase, ClientStorageError> =>
  Effect.tryPromise({
    try: () =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbNameFor(userId), OUTBOX_DB_VERSION)
        let settled = false

        request.onupgradeneeded = () => {
          const db = request.result
          // Every upgrade only adds the stores a build introduced: it never
          // touches `commands`, so a queue written by an older build survives.
          if (!db.objectStoreNames.contains(STORE)) {
            db.createObjectStore(STORE, { keyPath: 'seq', autoIncrement: true })
          }
          // Version 2 added movement publications; version 3 added the durable
          // intent header/progress records (#490).
          if (!db.objectStoreNames.contains(MOVEMENT_PUBLICATIONS_STORE)) {
            db.createObjectStore(MOVEMENT_PUBLICATIONS_STORE, { keyPath: 'id' })
          }
          if (!db.objectStoreNames.contains(INTENTS_STORE)) {
            db.createObjectStore(INTENTS_STORE, { keyPath: 'id' })
          }
          if (!db.objectStoreNames.contains(INTENT_PROGRESS_STORE)) {
            db.createObjectStore(INTENT_PROGRESS_STORE, { keyPath: 'id' })
          }
        }

        // An older tab holding a lower-version connection would otherwise
        // make this open hang forever. Fail visibly instead of silently.
        request.onblocked = () => {
          if (settled) return
          settled = true
          reject(
            new Error(
              'Otra pestaña mantiene abierto el almacenamiento local. Recarga o cierra las demás pestañas.',
            ),
          )
        }
        request.onsuccess = () => {
          const db = request.result
          if (settled) {
            // The blocked upgrade eventually finished after we reported the
            // error; do not leak that late connection.
            db.close()
            return
          }
          settled = true
          // Yield the connection to a newer build instead of blocking it.
          db.onversionchange = () => db.close()
          resolve(db)
        }
        request.onerror = () => {
          if (settled) return
          settled = true
          reject(request.error ?? new Error('No se pudo abrir el outbox IndexedDB.'))
        }
      }),
    catch: (cause) => storageError(cause, 'No se pudo abrir el outbox IndexedDB.'),
  })

/** Resolves one IndexedDB request; shared with the movement publication transaction. */
export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Fallo en operación del outbox.'))
  })
}

/** Resolves when an IndexedDB transaction commits; shared with the movement publication transaction. */
export function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('Fallo en transacción del outbox.'))
    tx.onabort = () => reject(tx.error ?? new Error('Transacción del outbox abortada.'))
  })
}

function formatIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): string {
  return issues
    .map((issue) => `${issue.path.map(String).join('.') || '(raíz)'}: ${issue.message}`)
    .join('; ')
}

interface InvalidCommandFields {
  readonly issues: readonly { path: readonly PropertyKey[]; message: string }[]
  readonly message: string
}

export class InvalidCommandError extends Data.TaggedError(
  'InvalidCommandError',
)<InvalidCommandFields> {
  constructor(issues: InvalidCommandFields['issues']) {
    super({
      issues,
      message: `Comando de sincronización inválido: ${formatIssues(issues)}`,
    })
  }
}

const withOutbox = <A>(
  message: string,
  run: (db: IDBDatabase) => Promise<A>,
): Effect.Effect<A, ClientStorageError, ClientStorage> =>
  Effect.gen(function* () {
    const { outbox } = yield* ClientStorage
    return yield* Effect.tryPromise({
      try: () => run(outbox),
      catch: (cause) => storageError(cause, message),
    })
  })

/** Same as `withOutbox`, but a merge that breaks the entity schema stays a typed rejection. */
const withValidatedOutbox = <A>(
  message: string,
  run: (db: IDBDatabase) => Promise<A>,
): Effect.Effect<A, InvalidCommandError | ClientStorageError, ClientStorage> =>
  Effect.gen(function* () {
    const { outbox } = yield* ClientStorage
    return yield* Effect.tryPromise({
      try: () => run(outbox),
      catch: (cause) =>
        cause instanceof InvalidCommandError ? cause : storageError(cause, message),
    })
  })

/** Generates a client-side `commandId` for idempotent replay (`sync_commands.id`). */
export function generateCommandId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // Extremely defensive fallback for environments without Web Crypto's
  // randomUUID (older browsers) — never hit in practice, just avoids a hard
  // crash on enqueue.
  return `cmd_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

/**
 * Validates one command the same way `enqueue` does, returning the parsed
 * command or throwing `InvalidCommandError`. Shared with the movement
 * publication transaction so a command written there gets the identical
 * guarantee without opening a second IndexedDB transaction.
 */
export function parseOutboxCommand(command: OutboxCommandInput): SyncCommandInput {
  const withId = { ...command, commandId: command.commandId ?? generateCommandId() }
  const parsed = syncCommandSchema.safeParse(withId)
  if (!parsed.success) {
    throw new InvalidCommandError(parsed.issues)
  }

  if (parsed.data.action === 'create') {
    const entityCheck = entityCreatePayloadSchemas[parsed.data.entityType].safeParse(
      parsed.data.data,
    )
    if (!entityCheck.success) {
      throw new InvalidCommandError(entityCheck.issues)
    }
  } else if (parsed.data.action === 'update') {
    const entityCheck = entityUpdateSchemas[parsed.data.entityType].safeParse(parsed.data.patch)
    if (!entityCheck.success) {
      throw new InvalidCommandError(entityCheck.issues)
    }
  }
  return parsed.data
}

/** Structural equality of payloads, independent of key insertion order. */
function equivalentPayload(a: unknown, b: unknown): boolean {
  return stableJson(a) === stableJson(b)
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

/**
 * The subset of a create payload the entity's update schema accepts. Identity
 * and grouping fields that only exist at creation (e.g. `userInstrument`'s
 * `instrumentId`) are dropped instead of making the update invalid.
 */
function editablePatch(
  entityType: SyncEntityType,
  data: Record<string, unknown>,
): Record<string, unknown> | null {
  const rest = { ...data }
  delete rest.id
  const parsed = safeParse(entityUpdateSchemas[entityType].schema, rest, {
    onExcessProperty: 'ignore',
  })
  if (!parsed.success) return null
  const patch = parsed.data as Record<string, unknown>
  return Object.keys(patch).length > 0 ? patch : null
}

type CreateCommand = Extract<SyncCommandInput, { action: 'create' }>

/** The edit a `create` amounts to when its row already left this device under `entityId`. */
function editOfCreate({ entityType, data }: CreateCommand, entityId: string): SyncCommandInput {
  const patch = editablePatch(entityType, data) ?? {}
  return parseOutboxCommand({
    action: 'update',
    entityType,
    entityId,
    baseVersion: CREATED_VERSION,
    patch,
  })
}

/** The row a `create` with a natural key is for. */
function createdKey({ entityType, data }: CreateCommand): string | null {
  const fields = NATURAL_KEYS[entityType]
  return fields ? JSON.stringify([entityType, ...fields.map((field) => data[field])]) : null
}

/**
 * Validates and appends a command to the outbox. Adds `commandId` if the
 * caller didn't supply one. Fails with `InvalidCommandError` if the command
 * doesn't match the server's schema, or if its per-entity `data`/`patch`
 * doesn't match `entityCreatePayloadSchemas`/`entityUpdateSchemas` — the same
 * schemas `apply-command.ts` validates against server-side, applied here too
 * so a payload with no destination in the model fails visibly at the moment
 * it's typed, not silently once it reaches the server (audit §2.3, issue
 * #138). The *payload* schemas, not the bare create ones, because the client
 * may mint the entity's own identity (`id`, ADR 0001) and the server accepts
 * it in the same `create` — the bare schemas would reject it and drop the
 * write (issue #143). Enqueueing a bad command would otherwise poison the
 * batch (`POST /api/sync` is fail-fast).
 */
export const enqueue = (
  command: OutboxCommandInput,
  context: EditContext = {},
): Effect.Effect<OutboxEntry, InvalidCommandError | ClientStorageError, ClientStorage> =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => parseOutboxCommand(command),
      catch: (cause) => {
        if (cause instanceof InvalidCommandError) return cause
        throw cause
      },
    })

    const entry: Omit<OutboxEntry, 'seq'> = {
      command: parsed,
      enqueuedAt: new Date().toISOString(),
      attempts: 0,
      ...editContextOf(context),
    }

    return yield* withOutbox('No se pudo encolar el comando.', async (db) => {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      if (parsed.action === 'create') {
        // The client identity is the entity's own id (ADR 0001), so two
        // `create`s for the same id are the same effect, never two rows. The
        // queue reuses the existing entry only when its content is equivalent:
        // silently dropping changed content would lose the user's edit.
        const identity = (parsed.data as { id?: unknown }).id
        if (typeof identity === 'string') {
          const queued = (await requestToPromise(
            store.getAll() as IDBRequest<OutboxEntry[]>,
          )) as OutboxEntry[]
          const existing = queued.find(
            (candidate) =>
              candidate.command.action === 'create' &&
              candidate.command.entityType === parsed.entityType &&
              (candidate.command.data as { id?: unknown }).id === identity,
          )
          if (existing && existing.command.action === 'create') {
            if (equivalentPayload(existing.command.data, parsed.data)) {
              await txDone(tx)
              return existing
            }
            if (!mayHaveLeft(existing)) {
              // Never sent: fold the accepted content into the still-queued
              // create, the same rule `amendPendingCreate` applies.
              const folded = {
                ...existing,
                command: { ...existing.command, data: parsed.data },
              }
              store.put(folded)
              await txDone(tx)
              return folded
            }
            // The create may already be on the wire with an uncertain
            // outcome. Rewriting its content would break an idempotent resend,
            // so the changed fields travel as a distinct command id addressed
            // at the same client identity (ADR 0003 rebases its version).
            const patch = editablePatch(parsed.entityType, parsed.data)
            if (patch) {
              const update = parseOutboxCommand({
                action: 'update',
                entityType: parsed.entityType,
                entityId: identity,
                baseVersion: 0,
                patch,
              })
              const seq = await requestToPromise(
                store.add({ ...entry, command: update }) as IDBRequest<number>,
              )
              await txDone(tx)
              return { ...entry, command: update, seq }
            }
            // No editable field survives the patch schema: carry the whole
            // payload as a new create with its own command id.
            const fresh = parseOutboxCommand({
              ...parsed,
              commandId: generateCommandId(),
            } as OutboxCommandInput)
            const seq = await requestToPromise(
              store.add({ ...entry, command: fresh }) as IDBRequest<number>,
            )
            await txDone(tx)
            return { ...entry, command: fresh, seq }
          }
        }
      }
      const key = await requestToPromise(store.add(entry) as IDBRequest<number>)
      await txDone(tx)
      return { ...entry, seq: key }
    })
  })

/**
 * Appends several commands in one transaction: either all of them survive closing the app or none
 * does. A `create` of a row whose own `create` is still queued, by its natural key, takes its
 * place, or follows it as an edit once it may have left. `confirmedId` finds the row of one the
 * server has just confirmed, which is in the queue no more.
 */
export const enqueueAll = (
  commands: readonly OutboxCommandInput[],
  confirmedId: (command: CreateCommand) => string | undefined,
): Effect.Effect<void, InvalidCommandError | ClientStorageError, ClientStorage> =>
  Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => commands.map(parseOutboxCommand),
      catch: (cause) => {
        if (cause instanceof InvalidCommandError) return cause
        throw cause
      },
    })
    const enqueuedAt = new Date().toISOString()
    yield* withOutbox('No se pudieron encolar los comandos.', async (db) => {
      const tx = db.transaction(STORE, 'readwrite')
      const store = tx.objectStore(STORE)
      const queued = new Map<string, { entry: OutboxEntry; id: string }>()
      for (const entry of await requestToPromise(store.getAll() as IDBRequest<OutboxEntry[]>)) {
        if (entry.command.action !== 'create') continue
        const key = createdKey(entry.command)
        if (key) queued.set(key, { entry, id: String(entry.command.data.id) })
      }
      for (const command of parsed) {
        if (command.action !== 'create') {
          store.add({ command, enqueuedAt, attempts: 0 })
          continue
        }
        const earlier = queued.get(createdKey(command) ?? '')
        const id = earlier ? earlier.id : confirmedId(command)
        if (earlier && !mayHaveLeft(earlier.entry)) {
          const { commandId } = earlier.entry.command
          const data = { ...command.data, id }
          store.put({ ...earlier.entry, command: { ...command, commandId, data }, enqueuedAt })
        } else {
          const next = id ? editOfCreate(command, id) : command
          const onlyIfCreated = Boolean(id && command.onlyIfMissing)
          store.add({
            command: next,
            enqueuedAt,
            attempts: 0,
            ...(onlyIfCreated ? { onlyIfCreated } : {}),
          })
        }
      }
      await txDone(tx)
    })
  })

/** Returns every queued entry, in FIFO order. */
export const listAll = (): Effect.Effect<OutboxEntry[], ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo leer el outbox.', async (db) => {
    const tx = db.transaction(STORE, 'readonly')
    const result = await requestToPromise(
      tx.objectStore(STORE).getAll() as IDBRequest<OutboxEntry[]>,
    )
    await txDone(tx)
    return result
  })

/** Returns the next `limit` entries to send, in FIFO order (batches are ≤5). */
export const peekBatch = (
  limit = 5,
): Effect.Effect<OutboxEntry[], ClientStorageError, ClientStorage> =>
  Effect.map(listAll(), (all) => all.slice(0, limit))

export const count = (): Effect.Effect<number, ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo contar el outbox.', async (db) => {
    const tx = db.transaction(STORE, 'readonly')
    const result = await requestToPromise(tx.objectStore(STORE).count())
    await txDone(tx)
    return result
  })

/** Removes confirmed entries from the queue (server accepted/replayed them). */
export const acknowledge = (
  seqs: number[],
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  seqs.length === 0
    ? Effect.void
    : withOutbox('No se pudo confirmar el outbox.', async (db) => {
        const tx = db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        for (const seq of seqs) {
          store.delete(seq)
        }
        await txDone(tx)
      })

export interface RebaseTarget extends Pick<EditContext, 'reapplied'> {
  seq: number
  baseVersion: number | undefined
}

/**
 * Readdresses commands that conflicted to the server's current version (ADR
 * 0003), each in its own place in the queue. Taking one out to append it again
 * left a gap where nothing held the change (a render showed the old value, and
 * a closed tab lost it) and put it behind newer changes to the same row, which
 * it then overwrote. The `commandId` is new: the server settled the old one.
 */
export const rebase = (
  targets: ReadonlyArray<RebaseTarget>,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  targets.length === 0
    ? Effect.void
    : withOutbox('No se pudo reaplicar el cambio pendiente.', async (db) => {
        const tx = db.transaction(STORE, 'readwrite')
        const store = tx.objectStore(STORE)
        for (const { seq, baseVersion, reapplied } of targets) {
          const existing = await requestToPromise(
            store.get(seq) as IDBRequest<OutboxEntry | undefined>,
          )
          if (!existing || existing.command.action === 'create') continue
          store.put({
            seq,
            command: {
              ...existing.command,
              commandId: generateCommandId(),
              ...(baseVersion === undefined ? {} : { baseVersion }),
            } as SyncCommandInput,
            enqueuedAt: existing.enqueuedAt,
            attempts: 0,
            ...editContextOf({ ...existing, reapplied }),
          } satisfies OutboxEntry)
        }
        await txDone(tx)
      })

/** Marks everything waiting to be sent, once a restore has replaced the user's data. */
export const markBeforeRestore = (): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo marcar la cola.', async (db) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const entries = await requestToPromise(store.getAll() as IDBRequest<OutboxEntry[]>)
    for (const entry of entries) store.put({ ...entry, beforeRestore: true })
    await txDone(tx)
  })

/** Forgets which versions are this device's own, once the server may give the same ones again. */
export const forgetOwnEdits = (): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo actualizar la cola.', async (db) => {
    const tx = db.transaction(MOVEMENT_PUBLICATIONS_STORE, 'readwrite')
    tx.objectStore(MOVEMENT_PUBLICATIONS_STORE).delete(
      IDBKeyRange.bound(OWN_EDITS_PREFIX, `${OWN_EDITS_PREFIX}\uffff`),
    )
    await txDone(tx)
  })

/** Records a failed send attempt (retry/backoff bookkeeping) without dequeuing. */
export const recordFailure = (
  seq: number,
  error: string,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo registrar el fallo del outbox.', async (db) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const existing = await requestToPromise(store.get(seq) as IDBRequest<OutboxEntry | undefined>)
    if (existing) {
      store.put({ ...existing, attempts: existing.attempts + 1, lastError: error })
    }
    await txDone(tx)
  })

/** Empties the whole queue (commands, intents and their progress). */
export const clear = (): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo vaciar el outbox.', async (db) => {
    const tx = db.transaction(
      [STORE, MOVEMENT_PUBLICATIONS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE],
      'readwrite',
    )
    tx.objectStore(STORE).clear()
    tx.objectStore(MOVEMENT_PUBLICATIONS_STORE).clear()
    tx.objectStore(INTENTS_STORE).clear()
    tx.objectStore(INTENT_PROGRESS_STORE).clear()
    await txDone(tx)
  })

/**
 * Predicate over a still-queued `create`'s payload — the identity it is
 * addressable by before the server has acknowledged it.
 */
export type PendingCreateMatch = (data: Record<string, unknown>) => boolean

/**
 * Finds a still-queued `create` command for one entity type whose payload
 * matches — used by the client-side command-mapping layer
 * (`src/lib/client/command-mapping.ts`, WP7b) to fold a later edit into an
 * unacknowledged create, or cancel it outright, instead of emitting an
 * `update`/`remove` command the server can't yet address.
 *
 * The match is over the payload itself, not a data-derived correlation id:
 * an entity created from now on carries its own identity (`data.id`, ADR
 * 0001) from the first instant, and one with a real natural key (category
 * name+kind, budget cell, snapshot) is matched on those attributes.
 */
export const findPendingCreate = (
  entityType: SyncEntityType,
  match: PendingCreateMatch,
): Effect.Effect<OutboxEntry | undefined, ClientStorageError, ClientStorage> =>
  Effect.map(listAll(), (all) =>
    all.find(
      (entry) =>
        entry.command.action === 'create' &&
        entry.command.entityType === entityType &&
        match(entry.command.data as Record<string, unknown>),
    ),
  )

/**
 * Merges additional fields into a still-queued `create` command's `data`
 * payload. Returns `false`, writing nothing, if the entry no longer exists,
 * isn't a pending create or may have left already (`mayHaveLeft`).
 *
 * Validates the merged `data` against `entityCreatePayloadSchemas` before
 * writing (fails with `InvalidCommandError`, leaving the still-queued create
 * untouched) — folding a patch in is as much "encolar" as a fresh `enqueue`
 * call, so it gets the same guarantee: a field with no destination fails here
 * instead of silently corrupting the pending create (issue #138). The payload
 * schema, not the bare create one, so a create that already carries the
 * client-minted identity keeps accepting patches (ADR 0001).
 */
export const amendPendingCreate = (
  seq: number,
  patch: Record<string, unknown>,
): Effect.Effect<boolean, InvalidCommandError | ClientStorageError, ClientStorage> =>
  withValidatedOutbox('No se pudo ampliar el comando pendiente.', async (db) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const existing = await requestToPromise(store.get(seq) as IDBRequest<OutboxEntry | undefined>)
    let amended = false
    if (existing && existing.command.action === 'create' && !mayHaveLeft(existing)) {
      const { balanceChanges, ...fields } = patch
      const mergedData: Record<string, unknown> = { ...existing.command.data, ...fields }
      if (balanceChanges) {
        mergedData.balances = applyBalanceChanges(
          (mergedData.balances ?? []) as BalanceChange[],
          balanceChanges as BalanceChange[],
        )
      }
      // From here on it is an edit made by hand, which goes over what another device wrote.
      const command = { ...existing.command, data: mergedData }
      delete command.onlyIfMissing
      const { automatic: _automatic, ...entry } = existing
      void _automatic
      const entityCheck =
        entityCreatePayloadSchemas[existing.command.entityType].safeParse(mergedData)
      if (!entityCheck.success) {
        throw new InvalidCommandError(entityCheck.issues)
      }
      store.put({ ...entry, command, enqueuedAt: new Date().toISOString() })
      amended = true
    }
    await txDone(tx)
    return amended
  })

/**
 * Discards a still-queued command locally without contacting the server
 * (e.g. an entity created and deleted again before its `create` command
 * ever synced). Returns `false`, leaving the entry, if it may have left already
 * (`mayHaveLeft`): withdrawing it here would not undo it on the server.
 */
export const discard = (seq: number): Effect.Effect<boolean, ClientStorageError, ClientStorage> =>
  withOutbox('No se pudo descartar el comando del outbox.', async (db) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const existing = await requestToPromise(store.get(seq) as IDBRequest<OutboxEntry | undefined>)
    const discardable = existing !== undefined && !mayHaveLeft(existing)
    if (discardable) store.delete(seq)
    await txDone(tx)
    return discardable
  })

/** Deletes the entire per-user outbox database (logout). */
export const wipeOutbox = (userId: string): Effect.Effect<void, ClientStorageError> =>
  Effect.tryPromise({
    try: () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(dbNameFor(userId))
        request.onsuccess = () => resolve(undefined)
        request.onerror = () =>
          reject(request.error ?? new Error('No se pudo borrar el outbox IndexedDB.'))
        request.onblocked = () =>
          reject(new Error('Otra pestaña mantiene abierto el outbox IndexedDB.'))
      }),
    catch: (cause) => storageError(cause, 'No se pudo borrar el outbox IndexedDB.'),
  })
