/**
 * Durable intent records over the per-user queue database (#490).
 *
 * A financial action the user can start while offline is accepted only after
 * its intent and its fixed targets are persisted. The records live in the same
 * IndexedDB database as `commands` (see `outbox.ts`) so three things happen in
 * one readwrite transaction, serialised across tabs by IndexedDB itself:
 *
 * - accepting an intent and its fixed target ids;
 * - publishing the commands that carry out a step and marking that step
 *   `queued` (a second tab sees the step is no longer `pending` and does not
 *   publish it again);
 * - retiring an acknowledged command and advancing its step.
 *
 * `commands` entries stay byte-compatible with `POST /api/sync`: the intent
 * link only rides on the queue entry, never inside the command. The cache is a
 * separate, reconstructible database, so confirmed results are absorbed there
 * before this module retires the command; an interruption in between leaves
 * the same command available for an idempotent resend.
 *
 * This module is intentionally a storage protocol, not a flow executor: it
 * knows intent headers, named steps and command outcomes, while each caller
 * (`instrument-link.ts`, `recurring-write.ts` and `recurring-rule-write.ts`)
 * owns its own rules and rebuilds commands from live state. A step can carry a
 * `waitingFor` dependency (the catalog configuration of #491) and a
 * transactionally checked occurrence reservation (#493) without turning this
 * into a generic workflow grammar.
 */

import { Effect } from 'effect'

import {
  COMMANDS_STORE,
  INTENTS_STORE,
  INTENT_PROGRESS_STORE,
  InvalidCommandError,
  MOVEMENT_PUBLICATIONS_STORE,
  ownEditsId,
  editContextOf,
  generateCommandId,
  isRebasable,
  mayHaveLeft,
  parseOutboxCommand,
  requestToPromise,
  txDone,
  type OutboxCommandInput,
  type OutboxEntry,
} from './outbox'
import type { MovementPublicationRecord } from './movement-publication'
import type { CommandResolution, SyncEntityType } from '../server/sync/command-schemas'
import { ClientStorage, storageError, type ClientStorageError } from './storage'

/** A value that survives IndexedDB's structured clone unchanged. */
export type IntentPayloadValue = string | number | boolean | null
export type IntentPayload = Record<string, IntentPayloadValue>

export type DurableIntentKind = 'instrumentLink' | 'pendingConfirmation' | 'recurringRuleWrite'
export type DurableIntentState =
  'local-saved' | 'waiting' | 'sending' | 'confirmed' | 'failed' | 'partial' | 'discarded'
export type IntentStepState =
  'pending' | 'queued' | 'sending' | 'confirmed' | 'failed' | 'cancelled'
/** Why an unresolved intent is not publishing yet. */
export type IntentWaitReason = 'connection' | 'catalog' | 'private-configuration'

export interface DurableIntentRecord {
  id: string
  kind: DurableIntentKind
  ownerUserId: string
  createdAt: string
  updatedAt: string
  state: DurableIntentState
  /** The ids fixed when the user asked; recovery never adds new ones. */
  targetIds: readonly string[]
  /** Kind-specific durable data (never a full old snapshot to replay). */
  payload: IntentPayload
  waitingFor: IntentWaitReason | null
  /** A definitive failure that needs an explicit retry or discard. */
  failure: string | null
  discardRequested: boolean
}

export interface IntentProgressRecord {
  /** `${intentId}:${step}` */
  id: string
  intentId: string
  step: string
  state: IntentStepState
  commandId: string | null
  seq: number | null
  /** Publication attempts for this step (each one is a new command). */
  attempt: number
  lastError: string | null
  claimedBy: string | null
  claimedAt: string | null
  updatedAt: string
}

export interface DurableIntentView {
  intent: DurableIntentRecord
  steps: IntentProgressRecord[]
}

export interface AcceptDurableIntentInput {
  id?: string
  kind: DurableIntentKind
  ownerUserId: string
  targetIds: readonly string[]
  payload?: IntentPayload
  /** Step keys; one per target by default (link) or named phases (#492). */
  steps?: readonly string[]
  /** Why the intent is not publishing yet (a dependency it waits for). */
  waitingFor?: IntentWaitReason
  /**
   * Commands already queued before the intent existed (the quote configuration
   * written when the user added the instrument). They are tagged as this
   * intent's steps in the same transaction that accepts it, so their outcome
   * can be recorded against the intent without rewriting their content.
   */
  adopt?: readonly AdoptIntentCommandInput[]
  /** Commands published in the acceptance transaction itself. */
  commands?: readonly IntentCommandInput[]
  /**
   * Movement generation records committed with the acceptance (#489/#492).
   * A movement created by an accepted intent must carry the same publication
   * record as one published through `publishMovementCommands`, so later link
   * work reads one shape instead of treating it as an implicit generation 0.
   */
  publications?: readonly IntentPublicationInput[]
}

/**
 * A movement publication record to commit with an acceptance (generation 1):
 * the movement-publication record minus the two fields acceptance itself
 * stamps. One shape, defined there, so the two writers cannot drift apart.
 */
export type IntentPublicationInput = Omit<MovementPublicationRecord, 'generation' | 'updatedAt'>

/** A still-queued command the accepted intent takes ownership of. */
export interface AdoptIntentCommandInput {
  step: string
  seq: number
}

export interface IntentCommandInput {
  step: string
  command: OutboxCommandInput
  /**
   * Occurrence this command creates (#493), checked **inside** the same
   * readwrite transaction that writes the command: two tabs may generate the
   * same rule+dueDate occurrence, and only one pending command may exist.
   * When another command already covers it, the step completes without
   * writing a duplicate.
   */
  occurrence?: { ruleId: string; dueDate: string }
  /** See `EditContext.automatic`. */
  automatic?: true
}

export interface PublishIntentCommandsResult {
  published: Array<{ step: string; seq: number; commandId: string }>
  skipped: string[]
}

export type IntentOutcomeStatus = 'confirmed' | 'failed' | 'pending' | 'uncertain'

export interface IntentCommandOutcome {
  entry: OutboxEntry
  status: IntentOutcomeStatus
  message?: string
  /**
   * Explicit canonical occurrence/Movement ids returned by the server (#658).
   * When present, the outcome adopts them in the same transaction that retires
   * the command: intent payload/targets, dependent queued references and a
   * replaced optimistic Movement all converge to the canonical ids.
   */
  resolution?: CommandResolution
}

/** A plain (non-intent) command outcome that carried a canonical resolution. */
export interface PlainCommandResolution {
  entry: OutboxEntry
  resolution: CommandResolution
}

/** A client-minted Movement replaced by a canonical server resolution. */
export interface RetireTransactionInput {
  id: string
  /** Version to remove on the server when the optimistic row already landed. */
  baseVersion: number
}

export interface CommitIntentCommandsInput {
  /** Seqs of commands that do not belong to an intent. */
  plainSeqs?: readonly number[]
  outcomes: readonly IntentCommandOutcome[]
  /** Canonical resolutions of commands without an intent (#658). */
  plainResolutions?: readonly PlainCommandResolution[]
  /** Ghost Movements whose server rows must be removed (#658). */
  retireTransactions?: readonly RetireTransactionInput[]
  /** Rows the server already held under another id, by the id this client created them with. */
  replacedRows?: ReadonlyMap<string, ReplacedRow>
  /** Edits the server applied: what is made on their base goes on top of them. */
  appliedEdits?: readonly AppliedEdit[]
}

export interface AppliedEdit {
  entityType: SyncEntityType | 'userSettings'
  /** Empty for the settings: each user has only one row. */
  entityId: string
  baseVersion: number
  /** The version the edit left. */
  version: number
}

/** The row of the settings in `AppliedEdit`. */
export const SETTINGS_ROW = { entityType: 'userSettings', entityId: '' } as const

/**
 * An unbroken run of versions of a row, each left by an edit of this device on the one before. A
 * change made on any of them is on top of nobody else's, so it can go on the last one.
 */
interface OwnEdits {
  /** `ownEditsId` */
  id: string
  from: number
  to: number
}

export interface ReplacedRow {
  entityType: SyncEntityType
  /** The canonical id. */
  entityId: string
  /** The version this client's create left, when it was applied to the canonical row. */
  version?: number
}

export interface AdoptIntentResolutionInput {
  intentId: string
  resolution: CommandResolution
  /** Identities the intent was addressing before the canonical resolution. */
  previous?: {
    occurrenceId?: string | null
    transactionId?: string | null
  }
  /** Payload fields the owning module settles (canonical ids, adoption flags). */
  payload?: IntentPayload
  /** The server proved the intent's objective is fulfilled: settle every step. */
  complete?: boolean
  /** Remove a replaced optimistic Movement that already reached the server. */
  retireTransaction?: RetireTransactionInput | null
  /**
   * Commands built from the canonical rows (e.g. preserving permitted local
   * edits). They publish atomically only when the current payload flag
   * `adoptedEditPending` equals `expectedAdoptedEditPending`, so two tabs or a
   * reload cannot duplicate them.
   */
  commands?: readonly OutboxCommandInput[]
  expectedAdoptedEditPending?: boolean
}

export interface AdoptIntentResolutionResult {
  view: DurableIntentView | null
  /** commandIds of the corrective commands published by this call. */
  published: string[]
}

export interface CommitIntentCommandsResult {
  /** Intents whose conflicted step must be rebuilt from current state. */
  recover: string[]
}

export interface DiscardIntentResult {
  /** No uncertain request is left; the intent reached a terminal state. */
  finalized: boolean
  cancelled: number
  kept: number
  reconciling: number
}

export const INTENT_CLAIM_LEASE_MS = 30_000

const TERMINAL_INTENT_STATES: ReadonlySet<DurableIntentState> = new Set(['confirmed', 'discarded'])

export const isUnresolvedIntent = (intent: DurableIntentRecord): boolean =>
  intent.state !== 'confirmed' && intent.state !== 'discarded'

export const intentProgressId = (intentId: string, step: string): string => `${intentId}:${step}`

const TERMINAL_STEP_STATES: ReadonlySet<IntentStepState> = new Set(['confirmed', 'cancelled'])
const ACTIVE_STEP_STATES: ReadonlySet<IntentStepState> = new Set(['queued', 'sending'])

/** The state implied by step progress; the store's status surface renders it. */
export function deriveIntentState(
  intent: Pick<DurableIntentRecord, 'failure' | 'waitingFor'>,
  steps: readonly Pick<IntentProgressRecord, 'state'>[],
): DurableIntentState {
  const confirmed = steps.filter((step) => step.state === 'confirmed').length
  if (steps.some((step) => ACTIVE_STEP_STATES.has(step.state))) return 'sending'
  if (intent.failure !== null || steps.some((step) => step.state === 'failed'))
    return confirmed > 0 ? 'partial' : 'failed'
  if (steps.length > 0 && confirmed === steps.length) return 'confirmed'
  if (steps.some((step) => step.state === 'pending'))
    return intent.waitingFor ? 'waiting' : 'local-saved'
  return confirmed > 0 ? 'partial' : 'discarded'
}

function refreshed(
  intent: DurableIntentRecord,
  steps: IntentProgressRecord[],
): DurableIntentRecord {
  const next: DurableIntentRecord = {
    ...intent,
    state: deriveIntentState(intent, steps),
    updatedAt: new Date().toISOString(),
  }
  if (next.state !== 'waiting') next.waitingFor = null
  return next
}

function generateIntentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `intent_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

function failureMessage(steps: readonly IntentProgressRecord[]): string | null {
  return steps.find((step) => step.state === 'failed' && step.lastError)?.lastError ?? null
}

function withQueueDb<A>(
  message: string,
  run: (db: IDBDatabase) => Promise<A>,
): Effect.Effect<A, ClientStorageError, ClientStorage> {
  return Effect.gen(function* () {
    const { outbox } = yield* ClientStorage
    return yield* Effect.tryPromise({
      try: () => run(outbox),
      catch: (cause) => storageError(cause, message),
    })
  })
}

/** Accepts an intent only once its header and fixed targets are durable. */
export const acceptDurableIntent = (
  input: AcceptDurableIntentInput,
): Effect.Effect<DurableIntentView, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo guardar la vinculación en este dispositivo.', async (db) => {
    const tx = db.transaction(acceptanceStores(input), 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const view = await writeNewIntent(tx, input)
      await done
      return view
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

export interface AcceptOrReadDurableIntentResult {
  view: DurableIntentView
}

/**
 * Accepts the intent under a caller-chosen id, or returns the record a
 * concurrent acceptance already wrote. Acceptance keyed by the financial
 * action (e.g. one pending confirmation) must be idempotent across tabs: the
 * read and the write happen in the same transaction, so only one of them
 * creates the reservation and both agree on its fixed values.
 */
export const acceptOrReadDurableIntent = (
  input: AcceptDurableIntentInput & { id: string },
): Effect.Effect<AcceptOrReadDurableIntentResult, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo guardar la confirmación en este dispositivo.', async (db) => {
    const tx = db.transaction(acceptanceStores(input), 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const intentsStore = tx.objectStore(INTENTS_STORE)
      const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
      const existing = (await requestToPromise(
        intentsStore.get(input.id) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      if (existing) {
        const steps = await readIntentSteps(progressStore, existing.id)
        await done
        return { view: { intent: existing, steps } }
      }
      const view = await writeNewIntent(tx, input)
      await done
      return { view }
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

function acceptanceStores(input: AcceptDurableIntentInput): string[] {
  const stores = [COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE]
  if (input.publications?.length) stores.push(MOVEMENT_PUBLICATIONS_STORE)
  return stores
}

/**
 * Creates the intent header, its named steps and the commands/adoptions that
 * commit with the acceptance (#490/#491), all inside the caller's transaction.
 */
async function writeNewIntent(
  tx: IDBTransaction,
  input: AcceptDurableIntentInput,
): Promise<DurableIntentView> {
  const intentsStore = tx.objectStore(INTENTS_STORE)
  // Acceptance order is a durable fact: the caller that stops publishing a
  // rule at the first unresolved change depends on it, and two intents
  // accepted in the same millisecond must not compare equal.
  const existing = (await requestToPromise(
    intentsStore.getAll() as IDBRequest<DurableIntentRecord[]>,
  )) as DurableIntentRecord[]
  const latest = existing.reduce<number>((max, record) => {
    const value = Date.parse(record.createdAt)
    return Number.isFinite(value) && value > max ? value : max
  }, 0)
  const nowMs = Date.now()
  const now = new Date(latest >= nowMs ? latest + 1 : nowMs).toISOString()
  const intent: DurableIntentRecord = {
    id: input.id ?? generateIntentId(),
    kind: input.kind,
    ownerUserId: input.ownerUserId,
    createdAt: now,
    updatedAt: now,
    state: 'local-saved',
    targetIds: [...input.targetIds],
    payload: { ...(input.payload ?? {}) },
    waitingFor: input.waitingFor ?? null,
    failure: null,
    discardRequested: false,
  }
  const stepNames = [
    ...new Set([
      ...(input.steps ?? input.targetIds),
      ...(input.adopt ?? []).map((adopted) => adopted.step),
      ...(input.commands ?? []).map((command) => command.step),
    ]),
  ]
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  await requestToPromise(intentsStore.add(intent) as IDBRequest<IDBValidKey>)
  for (const step of stepNames) {
    const record: IntentProgressRecord = {
      id: intentProgressId(intent.id, step),
      intentId: intent.id,
      step,
      state: 'pending',
      commandId: null,
      seq: null,
      attempt: 0,
      lastError: null,
      claimedBy: null,
      claimedAt: null,
      updatedAt: now,
    }
    progressStore.add(record)
  }
  // The configuration dependency (#491) commits with the acceptance: an
  // already-queued command is adopted as-is, and a fresh one, if any, is
  // published in this same transaction. Nothing is reported accepted until
  // both the intent and its first step are durable.
  if (input.adopt?.length) await adoptIntentCommands(tx, intent.id, input.adopt)
  if (input.commands?.length) await writeIntentCommands(tx, intent.id, input.commands)
  if (input.publications?.length) writeAcceptancePublications(tx, input.publications)

  const recorded = await readIntentSteps(progressStore, intent.id)
  const byStep = new Map(recorded.map((step) => [step.step, step]))
  const steps = stepNames
    .map((step) => byStep.get(step))
    .filter((step): step is IntentProgressRecord => step !== undefined)
  const stored =
    ((await requestToPromise(
      intentsStore.get(intent.id) as IDBRequest<DurableIntentRecord | undefined>,
    )) as DurableIntentRecord | undefined) ?? intent
  const next = refreshed(stored, steps)
  intentsStore.put(next)
  return { intent: next, steps }
}

/**
 * Writes the movement generation records of the commands accepted in this
 * same transaction: the movement create exists and its generation is durable
 * together, so no later publication has to treat a confirmed movement as an
 * implicit generation 0.
 */
function writeAcceptancePublications(
  tx: IDBTransaction,
  publications: readonly IntentPublicationInput[],
): void {
  const store = tx.objectStore(MOVEMENT_PUBLICATIONS_STORE)
  const now = new Date().toISOString()
  for (const publication of publications) {
    store.put({
      id: publication.id,
      generation: 1,
      status: publication.status,
      type: publication.type,
      instrumentId: publication.instrumentId,
      unlinked: publication.unlinked,
      writerId: publication.writerId,
      origin: publication.origin,
      fingerprint: publication.fingerprint,
      updatedAt: now,
    })
  }
}

/** Reads the durable intents, oldest first, with their steps. */
export const listDurableIntents = (): Effect.Effect<
  DurableIntentView[],
  ClientStorageError,
  ClientStorage
> =>
  withQueueDb('No se pudieron leer las vinculaciones guardadas.', async (db) => {
    const tx = db.transaction([INTENTS_STORE, INTENT_PROGRESS_STORE], 'readonly')
    const intents = (await requestToPromise(
      tx.objectStore(INTENTS_STORE).getAll(),
    )) as DurableIntentRecord[]
    const progress = (await requestToPromise(
      tx.objectStore(INTENT_PROGRESS_STORE).getAll(),
    )) as IntentProgressRecord[]
    await txDone(tx)
    return intents
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map((intent) => ({
        intent,
        steps: progress
          .filter((step) => step.intentId === intent.id)
          .sort((a, b) => a.step.localeCompare(b.step)),
      }))
  })

/**
 * Publishes one command per pending step in a single transaction with the
 * progress records. Only `pending` steps are publishable: another tab that
 * already moved a step forward makes this call skip it instead of creating a
 * second command.
 */
export const publishIntentCommands = (
  intentId: string,
  commands: readonly IntentCommandInput[],
): Effect.Effect<
  PublishIntentCommandsResult,
  InvalidCommandError | ClientStorageError,
  ClientStorage
> =>
  Effect.gen(function* () {
    const { outbox } = yield* ClientStorage
    return yield* Effect.tryPromise({
      try: () => runIntentPublication(outbox, intentId, commands),
      catch: (cause) =>
        cause instanceof InvalidCommandError
          ? cause
          : storageError(cause, 'No se pudo publicar la vinculación.'),
    })
  })

async function runIntentPublication(
  db: IDBDatabase,
  intentId: string,
  commands: readonly IntentCommandInput[],
): Promise<PublishIntentCommandsResult> {
  const tx = db.transaction([COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
  const done = txDone(tx)
  done.catch(() => undefined)
  try {
    const result = await writeIntentCommands(tx, intentId, commands)
    await done
    return result
  } catch (error) {
    abortQuietly(tx)
    throw error
  }
}

/**
 * Tags already-queued commands as an intent's steps in the acceptance
 * transaction: same `commandId`/content, no new command. A seq that no longer
 * exists (another tab acknowledged it first) leaves its step `pending`, so the
 * owning module rebuilds it from current state instead of replaying a ghost.
 */
async function adoptIntentCommands(
  tx: IDBTransaction,
  intentId: string,
  adopt: readonly AdoptIntentCommandInput[],
): Promise<void> {
  const now = new Date().toISOString()
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  for (const adopted of adopt) {
    const entry = (await requestToPromise(
      commandStore.get(adopted.seq) as IDBRequest<OutboxEntry | undefined>,
    )) as OutboxEntry | undefined
    if (!entry || entry.intent) continue
    const progress = (await requestToPromise(
      progressStore.get(intentProgressId(intentId, adopted.step)) as IDBRequest<
        IntentProgressRecord | undefined
      >,
    )) as IntentProgressRecord | undefined
    if (!progress || progress.state !== 'pending') continue
    commandStore.put({
      ...entry,
      intent: { intentId, step: adopted.step },
    } satisfies OutboxEntry)
    progressStore.put({
      ...progress,
      state: 'queued',
      commandId: entry.command.commandId,
      seq: adopted.seq,
      attempt: progress.attempt + 1,
      lastError: null,
      claimedBy: null,
      claimedAt: null,
      updatedAt: now,
    } satisfies IntentProgressRecord)
  }
}

/** Adopts an untagged queued `create` for the same client identity, if any. */
async function adoptEquivalentCreate(
  tx: IDBTransaction,
  intentId: string,
  step: string,
  command: OutboxEntry['command'],
): Promise<{ seq: number; commandId: string } | null> {
  if (command.action !== 'create') return null
  const identity = (command.data as { id?: unknown }).id
  if (typeof identity !== 'string') return null
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const entries = (await requestToPromise(
    commandStore.getAll() as IDBRequest<OutboxEntry[]>,
  )) as OutboxEntry[]
  const existing = entries.find(
    (entry) =>
      !entry.intent &&
      entry.command.action === 'create' &&
      entry.command.entityType === command.entityType &&
      (entry.command.data as { id?: unknown }).id === identity,
  )
  if (!existing) return null
  const progress = (await requestToPromise(
    progressStore.get(intentProgressId(intentId, step)) as IDBRequest<
      IntentProgressRecord | undefined
    >,
  )) as IntentProgressRecord | undefined
  if (!progress || progress.state !== 'pending') return null
  commandStore.put({ ...existing, intent: { intentId, step } } satisfies OutboxEntry)
  progressStore.put({
    ...progress,
    state: 'queued',
    commandId: existing.command.commandId,
    seq: existing.seq,
    attempt: progress.attempt + 1,
    lastError: null,
    claimedBy: null,
    claimedAt: null,
    updatedAt: new Date().toISOString(),
  } satisfies IntentProgressRecord)
  return { seq: existing.seq, commandId: existing.command.commandId }
}

async function writeIntentCommands(
  tx: IDBTransaction,
  intentId: string,
  commands: readonly IntentCommandInput[],
): Promise<PublishIntentCommandsResult> {
  const intentsStore = tx.objectStore(INTENTS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const intent = (await requestToPromise(
    intentsStore.get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  const result: PublishIntentCommandsResult = { published: [], skipped: [] }
  if (!intent) {
    result.skipped = commands.map((command) => command.step)
    return result
  }
  const blocked = intent.failure !== null || intent.discardRequested
  let completedOccurrence = false
  for (const input of commands) {
    const progress = (await requestToPromise(
      progressStore.get(intentProgressId(intentId, input.step)) as IDBRequest<
        IntentProgressRecord | undefined
      >,
    )) as IntentProgressRecord | undefined
    if (blocked || !progress || progress.state !== 'pending') {
      result.skipped.push(input.step)
      continue
    }
    const command = parseOutboxCommand(input.command)
    // The same client identity is the same create (ADR 0001). If the ordinary
    // editor path already queued this entity between the caller's read and this
    // transaction, adopt it instead of adding a second command for one effect.
    const adopted = await adoptEquivalentCreate(tx, intentId, input.step, command)
    if (adopted) {
      result.published.push({ step: input.step, ...adopted })
      continue
    }
    if (input.occurrence && (await hasQueuedOccurrence(commandStore, input.occurrence))) {
      // Another tab already reserved this rule+dueDate occurrence. Its pending
      // is the canonical one; this step is complete without a second command,
      // and the caller re-reads the record instead of publishing again.
      const now = new Date().toISOString()
      progressStore.put({
        ...progress,
        state: 'confirmed',
        commandId: null,
        seq: null,
        claimedBy: null,
        claimedAt: null,
        lastError: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      result.skipped.push(input.step)
      completedOccurrence = true
      continue
    }
    const now = new Date().toISOString()
    const entry: Omit<OutboxEntry, 'seq'> = {
      command,
      enqueuedAt: now,
      attempts: 0,
      intent: { intentId, step: input.step },
      ...(input.automatic ? { automatic: true } : {}),
    }
    const seq = await requestToPromise(commandStore.add(entry) as IDBRequest<number>)
    progressStore.put({
      ...progress,
      state: 'queued',
      commandId: command.commandId,
      seq,
      attempt: progress.attempt + 1,
      lastError: null,
      claimedBy: null,
      claimedAt: null,
      updatedAt: now,
    } satisfies IntentProgressRecord)
    result.published.push({ step: input.step, seq, commandId: command.commandId })
  }
  if (result.published.length > 0 || completedOccurrence) {
    const steps = await readIntentSteps(progressStore, intentId)
    intentsStore.put(refreshed({ ...intent, waitingFor: null }, steps))
  }
  return result
}

/** Occurrence guard evaluated against the commands this transaction can see. */
async function hasQueuedOccurrence(
  store: IDBObjectStore,
  occurrence: { ruleId: string; dueDate: string },
): Promise<boolean> {
  const entries = (await requestToPromise(
    store.getAll() as IDBRequest<OutboxEntry[]>,
  )) as OutboxEntry[]
  return entries.some((entry) => {
    const command = entry.command
    if (command.action !== 'create' || command.entityType !== 'pendingMovement') return false
    const data = command.data as { recurringRuleId?: unknown; dueDate?: unknown }
    return data.recurringRuleId === occurrence.ruleId && data.dueDate === occurrence.dueDate
  })
}

/**
 * Claims the commands a tab is about to send and returns them as this
 * transaction left them: that, and nothing read earlier, is what must be sent.
 * Every claimed entry gets its `sentAt` here, so an edit either lands before
 * (and is returned) or sees the entry as sent. A change on a version that this device has since
 * edited is moved on top of its own edits (`onOwnEdits`). The read/write on an intent's
 * step is the compare-and-set that keeps two tabs from publishing the same
 * outcome; the lease lets a restarted tab take over an abandoned claim. Plain
 * commands (no intent) are always claimable. The claim stops at a command
 * another tab holds: what follows may depend on it and must not overtake it.
 */
export const claimIntentCommands = (
  seqs: readonly number[],
  writerId: string,
  now = Date.now(),
): Effect.Effect<OutboxEntry[], ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo reclamar el envío de la vinculación.', async (db) => {
    const tx = db.transaction(
      [COMMANDS_STORE, INTENT_PROGRESS_STORE, MOVEMENT_PUBLICATIONS_STORE],
      'readwrite',
    )
    const done = txDone(tx)
    done.catch(() => undefined)
    const commandStore = tx.objectStore(COMMANDS_STORE)
    const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
    const claimed: OutboxEntry[] = []
    const claim = (entry: OutboxEntry): void => {
      const sent = { ...entry, sentAt: entry.sentAt ?? new Date(now).toISOString() }
      commandStore.put(sent)
      claimed.push(sent)
    }
    try {
      for (const seq of seqs) {
        const entry = (await requestToPromise(
          commandStore.get(seq) as IDBRequest<OutboxEntry | undefined>,
        )) as OutboxEntry | undefined
        if (!entry) continue
        if (!entry.intent) {
          claim(await onOwnEdits(tx.objectStore(MOVEMENT_PUBLICATIONS_STORE), entry))
          continue
        }
        const progress = (await requestToPromise(
          progressStore.get(
            intentProgressId(entry.intent.intentId, entry.intent.step),
          ) as IDBRequest<IntentProgressRecord | undefined>,
        )) as IntentProgressRecord | undefined
        if (!progress || TERMINAL_STEP_STATES.has(progress.state)) continue
        if (
          progress.claimedBy &&
          progress.claimedBy !== writerId &&
          progress.claimedAt &&
          now - Date.parse(progress.claimedAt) < INTENT_CLAIM_LEASE_MS
        )
          break
        progressStore.put({
          ...progress,
          state: 'sending',
          claimedBy: writerId,
          claimedAt: new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
        } satisfies IntentProgressRecord)
        claim(entry)
      }
      await done
      return claimed
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/** Releases a claim after a failed send: the same command stays resendable. */
export const releaseIntentClaims = (
  seqs: readonly number[],
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  seqs.length === 0
    ? Effect.void
    : withQueueDb('No se pudo liberar el envío de la vinculación.', async (db) => {
        const tx = db.transaction([COMMANDS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
        const done = txDone(tx)
        done.catch(() => undefined)
        const commandStore = tx.objectStore(COMMANDS_STORE)
        const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
        try {
          for (const seq of seqs) {
            const entry = (await requestToPromise(
              commandStore.get(seq) as IDBRequest<OutboxEntry | undefined>,
            )) as OutboxEntry | undefined
            if (!entry?.intent) continue
            const record = (await requestToPromise(
              progressStore.get(
                intentProgressId(entry.intent.intentId, entry.intent.step),
              ) as IDBRequest<IntentProgressRecord | undefined>,
            )) as IntentProgressRecord | undefined
            if (record?.claimedBy) {
              progressStore.put({
                ...record,
                claimedBy: null,
                claimedAt: null,
                updatedAt: new Date().toISOString(),
              } satisfies IntentProgressRecord)
            }
          }
          await done
        } catch (error) {
          abortQuietly(tx)
          throw error
        }
      })

/**
 * Retires acknowledged commands and advances their steps in one transaction.
 * `plainSeqs` are commands without an intent. `uncertain` outcomes (a lost
 * response or a cache that could not absorb the result) keep both the command
 * and its step alive so the same id/content is resent.
 */
export const commitIntentCommands = (
  input: CommitIntentCommandsInput,
): Effect.Effect<CommitIntentCommandsResult, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo confirmar la vinculación.', async (db) => {
    const tx = db.transaction(
      [COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE, MOVEMENT_PUBLICATIONS_STORE],
      'readwrite',
    )
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const result = await writeCommit(tx, input)
      await done
      return result
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/**
 * Adopts an explicit canonical occurrence/Movement resolution for one durable
 * intent (#658) in a single IndexedDB transaction:
 *
 * - updates the intent payload/targets and, when the server proved the
 *   objective fulfilled, settles its steps and retires its stale commands;
 * - remaps or removes queued commands that still address the old occurrence
 *   or Movement ids;
 * - retires the replaced optimistic Movement publication and queues its
 *   server removal when it already landed;
 * - optionally publishes corrective commands (permitted local edits) exactly
 *   once, guarded by the `adoptedEditPending` payload flag.
 */
export const adoptIntentResolution = (
  input: AdoptIntentResolutionInput,
): Effect.Effect<AdoptIntentResolutionResult, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo adoptar la resolución del servidor.', async (db) => {
    const tx = db.transaction(
      [COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE, MOVEMENT_PUBLICATIONS_STORE],
      'readwrite',
    )
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const result = await writeAdoption(tx, input)
      await done
      return result
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

type OutboxCommand = OutboxEntry['command']

interface ResolutionAliases {
  occurrences: Map<string, string>
  transactions: Map<string, string>
}

interface ResolutionRecord {
  command: OutboxCommand
  resolution: CommandResolution
  intentId?: string | null
}

function commandOccurrenceId(command: OutboxCommand): string | null {
  if (!('entityType' in command) || command.entityType !== 'pendingMovement') return null
  if (command.action === 'create') {
    const id = (command.data as { id?: unknown }).id
    return typeof id === 'string' && id ? id : null
  }
  if (command.action === 'update' || command.action === 'remove') {
    return command.entityId || null
  }
  return null
}

function commandTransactionId(command: OutboxCommand): string | null {
  if (!('entityType' in command)) return null
  if (command.entityType === 'transaction') {
    if (command.action === 'create') {
      const id = (command.data as { id?: unknown }).id
      return typeof id === 'string' && id ? id : null
    }
    if (command.action === 'update' || command.action === 'remove') return command.entityId || null
    return null
  }
  if (command.entityType === 'pendingMovement') {
    if (command.action === 'create') {
      const id = (command.data as { transactionId?: unknown }).transactionId
      return typeof id === 'string' && id ? id : null
    }
    if (command.action === 'update') {
      const id = (command.patch as { transactionId?: unknown }).transactionId
      return typeof id === 'string' && id ? id : null
    }
  }
  return null
}

function remapPendingPayload(
  payload: IntentPayload,
  aliases: ResolutionAliases,
): {
  payload: IntentPayload
  pendingId: string | null
  transactionId: string | null
  changed: boolean
} {
  let next = payload
  let changed = false
  const pendingId =
    typeof payload.pendingId === 'string' && payload.pendingId ? payload.pendingId : null
  const mappedPendingId = pendingId ? (aliases.occurrences.get(pendingId) ?? pendingId) : null
  if (pendingId && mappedPendingId && mappedPendingId !== pendingId) {
    next = { ...next, pendingId: mappedPendingId }
    changed = true
  }
  const transactionId =
    typeof payload.transactionId === 'string' && payload.transactionId
      ? payload.transactionId
      : null
  const mappedTransactionId = transactionId
    ? (aliases.transactions.get(transactionId) ?? transactionId)
    : null
  if (transactionId && mappedTransactionId && mappedTransactionId !== transactionId) {
    next = { ...next, transactionId: mappedTransactionId }
    changed = true
    if (next.edited === true && next.adoptedEditApplied !== true) {
      next = { ...next, adopted: true, adoptedEditPending: true }
    }
  }
  return { payload: next, pendingId: mappedPendingId, transactionId: mappedTransactionId, changed }
}

/** Deletes/rewrites queued commands that address replaced ids, all in `tx`. */
async function applyQueueAliases(
  tx: IDBTransaction,
  aliases: ResolutionAliases,
  retireMap: ReadonlyMap<string, RetireTransactionInput>,
  completeIntentIds: ReadonlySet<string>,
  now: string,
): Promise<Set<string>> {
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const settledIntents = new Set<string>()
  const entries = (await requestToPromise(
    commandStore.getAll() as IDBRequest<OutboxEntry[]>,
  )) as OutboxEntry[]
  const confirmOwnedStep = async (entry: OutboxEntry): Promise<void> => {
    if (!entry.intent) return
    const progress = (await requestToPromise(
      progressStore.get(intentProgressId(entry.intent.intentId, entry.intent.step)) as IDBRequest<
        IntentProgressRecord | undefined
      >,
    )) as IntentProgressRecord | undefined
    if (!progress || TERMINAL_STEP_STATES.has(progress.state)) return
    progressStore.put({
      ...progress,
      state: 'confirmed',
      seq: null,
      claimedBy: null,
      claimedAt: null,
      lastError: null,
      updatedAt: now,
    } satisfies IntentProgressRecord)
    settledIntents.add(entry.intent.intentId)
  }
  for (const entry of entries) {
    if (entry.intent && completeIntentIds.has(entry.intent.intentId)) {
      commandStore.delete(entry.seq)
      continue
    }
    const command = entry.command
    if (!('entityType' in command)) continue
    if (command.entityType === 'pendingMovement') {
      if (command.action === 'create') {
        const data = command.data as Record<string, unknown>
        const oldId = typeof data.id === 'string' ? data.id : ''
        if (oldId && aliases.occurrences.has(oldId)) {
          // A ghost occurrence create: the server already holds the canonical
          // one for this natural key.
          commandStore.delete(entry.seq)
          await confirmOwnedStep(entry)
          continue
        }
        const transactionId = data.transactionId
        if (typeof transactionId === 'string' && aliases.transactions.has(transactionId)) {
          commandStore.put({
            ...entry,
            command: {
              ...command,
              data: {
                ...data,
                transactionId: aliases.transactions.get(transactionId),
              },
            },
          } satisfies OutboxEntry)
        }
      } else if (command.action === 'update') {
        let changed = false
        let entityId = command.entityId
        if (aliases.occurrences.has(entityId)) {
          entityId = aliases.occurrences.get(entityId)!
          changed = true
        }
        const patch = command.patch as Record<string, unknown>
        let nextPatch = patch
        const transactionId = patch.transactionId
        if (typeof transactionId === 'string' && aliases.transactions.has(transactionId)) {
          nextPatch = { ...patch, transactionId: aliases.transactions.get(transactionId) }
          changed = true
        }
        if (changed) {
          commandStore.put({
            ...entry,
            command: { ...command, entityId, patch: nextPatch },
          } satisfies OutboxEntry)
        }
      } else if (command.action === 'remove') {
        if (aliases.occurrences.has(command.entityId)) {
          commandStore.put({
            ...entry,
            command: { ...command, entityId: aliases.occurrences.get(command.entityId)! },
          } satisfies OutboxEntry)
        }
      }
      continue
    }
    if (command.entityType === 'transaction') {
      if (command.action === 'create') {
        const data = command.data as Record<string, unknown>
        const oldId = typeof data.id === 'string' ? data.id : ''
        if (oldId && aliases.transactions.has(oldId)) {
          // An unsent optimistic Movement replaced by the canonical one.
          commandStore.delete(entry.seq)
          await confirmOwnedStep(entry)
        }
      } else if (command.action === 'update') {
        if (aliases.transactions.has(command.entityId)) {
          commandStore.put({
            ...entry,
            command: { ...command, entityId: aliases.transactions.get(command.entityId)! },
          } satisfies OutboxEntry)
        }
      } else if (command.action === 'remove') {
        if (aliases.transactions.has(command.entityId)) {
          commandStore.delete(entry.seq)
        }
      }
    }
  }
  // The replaced Movement may already exist server-side (it was acknowledged
  // before the canonical conflict surfaced): remove it with its real version.
  if (retireMap.size > 0) {
    const remaining = (await requestToPromise(
      commandStore.getAll() as IDBRequest<OutboxEntry[]>,
    )) as OutboxEntry[]
    for (const retire of retireMap.values()) {
      const alreadyQueued = remaining.some(
        (entry) =>
          entry.command.action === 'remove' &&
          'entityType' in entry.command &&
          entry.command.entityType === 'transaction' &&
          entry.command.entityId === retire.id,
      )
      if (alreadyQueued) continue
      const parsed = parseOutboxCommand({
        action: 'remove',
        entityType: 'transaction',
        entityId: retire.id,
        baseVersion: retire.baseVersion,
      })
      await requestToPromise(
        commandStore.add({
          command: parsed,
          enqueuedAt: now,
          attempts: 0,
        } satisfies Omit<OutboxEntry, 'seq'>) as IDBRequest<number>,
      )
    }
  }
  return settledIntents
}

/** Deletes the commands an intent owns and settles all of its steps. */
async function settleIntentSteps(tx: IDBTransaction, intentId: string, now: string): Promise<void> {
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const entries = (await requestToPromise(
    commandStore.getAll() as IDBRequest<OutboxEntry[]>,
  )) as OutboxEntry[]
  for (const entry of entries) {
    if (entry.intent?.intentId === intentId) commandStore.delete(entry.seq)
  }
  const steps = await readIntentSteps(progressStore, intentId)
  for (const step of steps) {
    if (step.state === 'confirmed') continue
    progressStore.put({
      ...step,
      state: 'confirmed',
      seq: null,
      claimedBy: null,
      claimedAt: null,
      lastError: null,
      updatedAt: now,
    } satisfies IntentProgressRecord)
  }
}

/**
 * Applies canonical resolutions to the queue and durable intents (#658):
 * obsolete references are remapped or dropped atomically, matching
 * pending-confirmation intents adopt the canonical occurrence and Movement,
 * and their stale steps retire instead of retrying the old link.
 */
async function applyResolutionBatch(
  tx: IDBTransaction,
  records: readonly ResolutionRecord[],
  retireTransactions: readonly RetireTransactionInput[],
): Promise<Set<string>> {
  const intentsStore = tx.objectStore(INTENTS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const publications = tx.objectStore(MOVEMENT_PUBLICATIONS_STORE)
  const now = new Date().toISOString()
  const aliases: ResolutionAliases = { occurrences: new Map(), transactions: new Map() }
  for (const record of records) {
    const oldOccurrence = commandOccurrenceId(record.command)
    if (
      oldOccurrence &&
      record.resolution.occurrenceId &&
      oldOccurrence !== record.resolution.occurrenceId
    ) {
      aliases.occurrences.set(oldOccurrence, record.resolution.occurrenceId)
    }
    const oldTransaction = commandTransactionId(record.command)
    if (
      oldTransaction &&
      record.resolution.transactionId &&
      oldTransaction !== record.resolution.transactionId
    ) {
      aliases.transactions.set(oldTransaction, record.resolution.transactionId)
    }
  }
  const intents = (await requestToPromise(
    intentsStore.getAll() as IDBRequest<DurableIntentRecord[]>,
  )) as DurableIntentRecord[]
  const completions = new Map<string, CommandResolution>()
  for (const intent of intents) {
    if (intent.kind !== 'pendingConfirmation') continue
    const payload = intent.payload
    const rawPending =
      typeof payload.pendingId === 'string' && payload.pendingId ? payload.pendingId : null
    const effectivePending = rawPending ? (aliases.occurrences.get(rawPending) ?? rawPending) : null
    for (const record of records) {
      if (
        !record.resolution.transactionId ||
        !('entityType' in record.command) ||
        record.command.entityType !== 'pendingMovement'
      ) {
        continue
      }
      const matchesOccurrence =
        (effectivePending !== null && record.resolution.occurrenceId === effectivePending) ||
        rawPending === record.resolution.occurrenceId
      if (!matchesOccurrence && record.intentId !== intent.id) continue
      completions.set(intent.id, record.resolution)
      const rawTransaction =
        typeof payload.transactionId === 'string' && payload.transactionId
          ? payload.transactionId
          : null
      if (rawTransaction && rawTransaction !== record.resolution.transactionId) {
        aliases.transactions.set(rawTransaction, record.resolution.transactionId)
      }
    }
  }
  const retireMap = new Map(retireTransactions.map((retire) => [retire.id, retire] as const))
  const settledIntents = await applyQueueAliases(
    tx,
    aliases,
    retireMap,
    new Set(completions.keys()),
    now,
  )
  for (const oldTransactionId of aliases.transactions.keys()) {
    const record = (await requestToPromise(
      publications.get(oldTransactionId) as IDBRequest<MovementPublicationRecord | undefined>,
    )) as MovementPublicationRecord | undefined
    if (record && record.status !== 'deleted') {
      publications.put({
        ...record,
        status: 'deleted',
        instrumentId: null,
        unlinked: record.instrumentId !== null || record.unlinked,
        fingerprint: '',
        updatedAt: now,
      } satisfies MovementPublicationRecord)
    }
  }
  const affected = new Set<string>()
  for (const intent of intents) {
    if (intent.kind !== 'pendingConfirmation') continue
    const mapped = remapPendingPayload(intent.payload, aliases)
    let payload = mapped.payload
    let changed = mapped.changed
    const targetIds = intent.targetIds.map((id) => aliases.occurrences.get(id) ?? id)
    if (targetIds.some((id, index) => id !== intent.targetIds[index])) changed = true
    const completion = completions.get(intent.id)
    if (completion) {
      if (payload.pendingId !== completion.occurrenceId) {
        payload = { ...payload, pendingId: completion.occurrenceId }
        changed = true
      }
      if (completion.transactionId && payload.transactionId !== completion.transactionId) {
        if (payload.edited === true && payload.adoptedEditApplied !== true) {
          payload = { ...payload, adoptedEditPending: true }
        }
        payload = { ...payload, transactionId: completion.transactionId, adopted: true }
        changed = true
      }
    }
    if (completion) {
      await settleIntentSteps(tx, intent.id, now)
      const steps = await readIntentSteps(progressStore, intent.id)
      intentsStore.put(
        refreshed({ ...intent, payload, targetIds, failure: null, waitingFor: null }, steps),
      )
      affected.add(intent.id)
    } else if (changed) {
      intentsStore.put({ ...intent, payload, targetIds })
      affected.add(intent.id)
    }
  }
  for (const settledId of settledIntents) {
    const intent = (await requestToPromise(
      intentsStore.get(settledId) as IDBRequest<DurableIntentRecord | undefined>,
    )) as DurableIntentRecord | undefined
    if (!intent) continue
    const steps = await readIntentSteps(progressStore, settledId)
    intentsStore.put(refreshed(intent, steps))
    affected.add(settledId)
  }
  return affected
}

async function writeAdoption(
  tx: IDBTransaction,
  input: AdoptIntentResolutionInput,
): Promise<AdoptIntentResolutionResult> {
  const intentsStore = tx.objectStore(INTENTS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const publications = tx.objectStore(MOVEMENT_PUBLICATIONS_STORE)
  const now = new Date().toISOString()
  const existingIntent = (await requestToPromise(
    intentsStore.get(input.intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  if (!existingIntent) return { view: null, published: [] }

  const aliases: ResolutionAliases = { occurrences: new Map(), transactions: new Map() }
  const previousOccurrence =
    input.previous?.occurrenceId ??
    (typeof existingIntent.payload.pendingId === 'string' && existingIntent.payload.pendingId
      ? existingIntent.payload.pendingId
      : null)
  const previousTransaction =
    input.previous?.transactionId ??
    (typeof existingIntent.payload.transactionId === 'string' &&
    existingIntent.payload.transactionId
      ? existingIntent.payload.transactionId
      : null)
  if (
    previousOccurrence &&
    input.resolution.occurrenceId &&
    previousOccurrence !== input.resolution.occurrenceId
  ) {
    aliases.occurrences.set(previousOccurrence, input.resolution.occurrenceId)
  }
  if (
    previousTransaction &&
    input.resolution.transactionId &&
    previousTransaction !== input.resolution.transactionId
  ) {
    aliases.transactions.set(previousTransaction, input.resolution.transactionId)
  }

  const intents = (await requestToPromise(
    intentsStore.getAll() as IDBRequest<DurableIntentRecord[]>,
  )) as DurableIntentRecord[]
  const completions = new Map<string, CommandResolution>()
  for (const candidate of intents) {
    if (candidate.kind !== 'pendingConfirmation') continue
    const payload = candidate.payload
    const rawPending =
      typeof payload.pendingId === 'string' && payload.pendingId ? payload.pendingId : null
    const effectivePending = rawPending ? (aliases.occurrences.get(rawPending) ?? rawPending) : null
    const matchesResolvedOccurrence =
      input.resolution.transactionId !== null &&
      effectivePending !== null &&
      effectivePending === input.resolution.occurrenceId
    if (candidate.id === input.intentId || matchesResolvedOccurrence) {
      if (candidate.id === input.intentId && input.complete) {
        completions.set(candidate.id, input.resolution)
      } else if (matchesResolvedOccurrence && input.resolution.transactionId) {
        completions.set(candidate.id, input.resolution)
      }
      if (input.resolution.transactionId) {
        const rawTransaction =
          typeof payload.transactionId === 'string' && payload.transactionId
            ? payload.transactionId
            : null
        if (rawTransaction && rawTransaction !== input.resolution.transactionId) {
          aliases.transactions.set(rawTransaction, input.resolution.transactionId)
        }
      }
    }
  }
  if (input.complete) completions.set(input.intentId, input.resolution)
  const retireMap = new Map<string, RetireTransactionInput>()
  if (input.retireTransaction) {
    retireMap.set(input.retireTransaction.id, input.retireTransaction)
  }
  const settledIntents = await applyQueueAliases(
    tx,
    aliases,
    retireMap,
    new Set(completions.keys()),
    now,
  )
  for (const oldTransactionId of aliases.transactions.keys()) {
    const record = (await requestToPromise(
      publications.get(oldTransactionId) as IDBRequest<MovementPublicationRecord | undefined>,
    )) as MovementPublicationRecord | undefined
    if (record && record.status !== 'deleted') {
      publications.put({
        ...record,
        status: 'deleted',
        instrumentId: null,
        unlinked: record.instrumentId !== null || record.unlinked,
        fingerprint: '',
        updatedAt: now,
      } satisfies MovementPublicationRecord)
    }
  }
  for (const candidate of intents) {
    if (candidate.kind !== 'pendingConfirmation') continue
    const mapped = remapPendingPayload(candidate.payload, aliases)
    let payload = mapped.payload
    let changed = mapped.changed
    const targetIds = candidate.targetIds.map((id) => aliases.occurrences.get(id) ?? id)
    if (targetIds.some((id, index) => id !== candidate.targetIds[index])) changed = true
    const completion = completions.get(candidate.id)
    if (completion) {
      if (payload.pendingId !== completion.occurrenceId) {
        payload = { ...payload, pendingId: completion.occurrenceId }
        changed = true
      }
      if (completion.transactionId && payload.transactionId !== completion.transactionId) {
        if (payload.edited === true && payload.adoptedEditApplied !== true) {
          payload = { ...payload, adoptedEditPending: true }
        }
        payload = { ...payload, transactionId: completion.transactionId, adopted: true }
        changed = true
      }
    }
    if (completion) {
      await settleIntentSteps(tx, candidate.id, now)
      const steps = await readIntentSteps(progressStore, candidate.id)
      intentsStore.put(
        refreshed({ ...candidate, payload, targetIds, failure: null, waitingFor: null }, steps),
      )
    } else if (changed) {
      intentsStore.put({ ...candidate, payload, targetIds })
    }
  }
  for (const settledId of settledIntents) {
    if (completions.has(settledId)) continue
    const intent = (await requestToPromise(
      intentsStore.get(settledId) as IDBRequest<DurableIntentRecord | undefined>,
    )) as DurableIntentRecord | undefined
    if (!intent) continue
    const steps = await readIntentSteps(progressStore, settledId)
    intentsStore.put(refreshed(intent, steps))
  }

  let current = (await requestToPromise(
    intentsStore.get(input.intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  if (!current) return { view: null, published: [] }
  const published: string[] = []
  let payloadOverride: IntentPayload | undefined = input.payload
  if (input.commands && input.commands.length > 0) {
    const flagMatches =
      input.expectedAdoptedEditPending === undefined ||
      current.payload.adoptedEditPending === input.expectedAdoptedEditPending
    if (flagMatches) {
      for (const commandInput of input.commands) {
        const command = parseOutboxCommand(commandInput)
        await requestToPromise(
          commandStore.add({
            command,
            enqueuedAt: now,
            attempts: 0,
          } satisfies Omit<OutboxEntry, 'seq'>) as IDBRequest<number>,
        )
        published.push(command.commandId)
      }
      if (current.payload.adoptedEditPending === true) {
        payloadOverride = { ...(payloadOverride ?? {}), adoptedEditPending: false }
      }
    }
  }
  if (payloadOverride) {
    current = { ...current, payload: { ...current.payload, ...payloadOverride } }
  }
  if (input.complete) {
    current = { ...current, failure: null, waitingFor: null }
  }
  const steps = await readIntentSteps(progressStore, current.id)
  const next = refreshed(current, steps)
  intentsStore.put(input.complete ? { ...next, failure: null } : next)
  const storedIntent = (await requestToPromise(
    intentsStore.get(input.intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  const storedSteps = await readIntentSteps(progressStore, input.intentId)
  return {
    view: storedIntent ? { intent: storedIntent, steps: storedSteps } : null,
    published,
  }
}

/**
 * What the user did to a row the server kept under another id goes to that one, except undoing a
 * copy that never replaced it.
 */
async function readdressReplacedRows(
  commandStore: IDBObjectStore,
  replaced: ReadonlyMap<string, ReplacedRow>,
): Promise<void> {
  const entries = (await requestToPromise(
    commandStore.getAll() as IDBRequest<OutboxEntry[]>,
  )) as OutboxEntry[]
  for (const entry of entries) {
    const { command } = entry
    if (command.action !== 'update' && command.action !== 'remove') continue
    const row = replaced.get(command.entityId)
    if (command.entityType !== row?.entityType) continue
    if (entry.onlyIfCreated && row.version === undefined) {
      commandStore.delete(entry.seq)
      continue
    }
    commandStore.put({
      ...entry,
      command: {
        ...command,
        entityId: row.entityId,
        baseVersion: row.version ?? command.baseVersion,
      },
    } satisfies OutboxEntry)
  }
}

/** Adds the edits the server has applied to the run of own versions of their rows. */
async function recordOwnEdits(
  ownEditsStore: IDBObjectStore,
  edits: readonly AppliedEdit[],
): Promise<void> {
  for (const { entityType, entityId, baseVersion, version } of edits) {
    const id = ownEditsId(entityType, entityId)
    const known = await requestToPromise(ownEditsStore.get(id) as IDBRequest<OwnEdits | undefined>)
    // A repeated answer brings back an old version.
    if (known && version <= known.to) continue
    const from = known?.to === baseVersion ? known.from : baseVersion
    ownEditsStore.put({ id, from, to: version } satisfies OwnEdits)
  }
}

/**
 * The change as it must go out: one made on a version that own edits have left behind goes on the
 * last of them. The server cannot have applied it on that base, only settled a conflict, hence the
 * new `commandId`.
 */
async function onOwnEdits(ownEditsStore: IDBObjectStore, entry: OutboxEntry): Promise<OutboxEntry> {
  const { command } = entry
  if (!isRebasable(entry) || !('baseVersion' in command) || command.baseVersion === undefined) {
    return entry
  }
  // It already goes on the version the server said it has.
  if (entry.reapplied) return entry
  const key = command.action === 'settingsUpdate' ? SETTINGS_ROW : command
  const own = await requestToPromise(
    ownEditsStore.get(ownEditsId(key.entityType, key.entityId)) as IDBRequest<OwnEdits | undefined>,
  )
  if (!own || command.baseVersion < own.from || command.baseVersion >= own.to) return entry
  return {
    seq: entry.seq,
    command: { ...command, commandId: generateCommandId(), baseVersion: own.to },
    enqueuedAt: entry.enqueuedAt,
    attempts: 0,
    ...editContextOf(entry),
  }
}

async function writeCommit(
  tx: IDBTransaction,
  input: CommitIntentCommandsInput,
): Promise<CommitIntentCommandsResult> {
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const intentsStore = tx.objectStore(INTENTS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const now = new Date().toISOString()
  const recover = new Set<string>()
  const affected = new Map<string, DurableIntentRecord>()
  const resolutionRecords: ResolutionRecord[] = []

  for (const seq of input.plainSeqs ?? []) commandStore.delete(seq)
  if (input.replacedRows?.size) await readdressReplacedRows(commandStore, input.replacedRows)
  await recordOwnEdits(tx.objectStore(MOVEMENT_PUBLICATIONS_STORE), input.appliedEdits ?? [])
  for (const plain of input.plainResolutions ?? []) {
    resolutionRecords.push({
      command: plain.entry.command,
      resolution: plain.resolution,
      intentId: null,
    })
  }

  for (const outcome of input.outcomes) {
    const { entry } = outcome
    if (outcome.resolution && outcome.status !== 'uncertain') {
      resolutionRecords.push({
        command: entry.command,
        resolution: outcome.resolution,
        intentId: entry.intent?.intentId ?? null,
      })
    }
    const ref = entry.intent
    if (!ref) {
      commandStore.delete(entry.seq)
      continue
    }
    const progress = (await requestToPromise(
      progressStore.get(intentProgressId(ref.intentId, ref.step)) as IDBRequest<
        IntentProgressRecord | undefined
      >,
    )) as IntentProgressRecord | undefined
    let intent = affected.get(ref.intentId)
    if (!intent) {
      intent = (await requestToPromise(
        intentsStore.get(ref.intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      if (intent) affected.set(ref.intentId, intent)
    }
    if (!progress) {
      commandStore.delete(entry.seq)
      continue
    }
    if (TERMINAL_STEP_STATES.has(progress.state)) {
      // The step already reached a terminal state (a duplicated acknowledgement):
      // never advance it twice.
      commandStore.delete(entry.seq)
      continue
    }
    if (outcome.status === 'uncertain') {
      progressStore.put({
        ...progress,
        state: 'sending',
        claimedBy: null,
        claimedAt: null,
        lastError: outcome.message ?? progress.lastError,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      continue
    }
    commandStore.delete(entry.seq)
    if (outcome.status === 'confirmed') {
      progressStore.put({
        ...progress,
        state: 'confirmed',
        seq: null,
        claimedBy: null,
        claimedAt: null,
        lastError: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
    } else if (outcome.status === 'failed') {
      progressStore.put({
        ...progress,
        state: 'failed',
        seq: null,
        claimedBy: null,
        claimedAt: null,
        lastError: outcome.message ?? 'El servidor rechazó este movimiento.',
        updatedAt: now,
      } satisfies IntentProgressRecord)
    } else {
      // Conflict: drop the stale command and rebuild from current state.
      progressStore.put({
        ...progress,
        state: 'pending',
        seq: null,
        claimedBy: null,
        claimedAt: null,
        lastError: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      recover.add(ref.intentId)
    }
  }

  const resolutionResult = await applyResolutionBatch(
    tx,
    resolutionRecords,
    input.retireTransactions ?? [],
  )

  const intentIds = new Set<string>([...affected.keys(), ...resolutionResult])
  for (const intentId of intentIds) {
    const intent = (await requestToPromise(
      intentsStore.get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
    )) as DurableIntentRecord | undefined
    if (!intent) continue
    let steps = await readIntentSteps(progressStore, intentId)
    let next = intent
    if (intent.discardRequested) {
      next = await settleDiscard(progressStore, intent, steps, now)
      steps = await readIntentSteps(progressStore, intentId)
    }
    const failure = failureMessage(steps)
    intentsStore.put({
      ...refreshed(next, steps),
      failure: next.failure ?? failure,
    })
  }
  return { recover: [...recover] }
}

/** Cancels the remaining cancellable steps of a discarded intent. */
async function settleDiscard(
  progressStore: IDBObjectStore,
  intent: DurableIntentRecord,
  steps: IntentProgressRecord[],
  now: string,
): Promise<DurableIntentRecord> {
  for (const step of steps) {
    if (step.state === 'failed' || step.state === 'pending') {
      progressStore.put({
        ...step,
        state: 'cancelled',
        seq: null,
        commandId: null,
        claimedBy: null,
        claimedAt: null,
        lastError: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
    }
  }
  const settled = await readIntentSteps(progressStore, intent.id)
  const uncertain = settled.some((step) => step.state === 'queued' || step.state === 'sending')
  return {
    ...intent,
    discardRequested: uncertain,
    failure: uncertain ? intent.failure : null,
    updatedAt: now,
  }
}

/** Marks an intent as waiting for a dependency instead of fabricating work. */
export const markIntentWaiting = (
  intentId: string,
  reason: IntentWaitReason,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo guardar el estado de la vinculación.', async (db) => {
    const tx = db.transaction([INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const intent = (await requestToPromise(
        tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      if (intent && !TERMINAL_INTENT_STATES.has(intent.state) && !intent.discardRequested) {
        const steps = await readIntentSteps(tx.objectStore(INTENT_PROGRESS_STORE), intentId)
        tx.objectStore(INTENTS_STORE).put(
          refreshed({ ...intent, waitingFor: reason, failure: null }, steps),
        )
      }
      await done
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/** A definitive failure the user can retry or discard. */
export const failDurableIntent = (
  intentId: string,
  message: string,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo guardar el fallo de la vinculación.', async (db) => {
    const tx = db.transaction([INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const intent = (await requestToPromise(
        tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      if (intent && !TERMINAL_INTENT_STATES.has(intent.state) && !intent.discardRequested) {
        const steps = await readIntentSteps(tx.objectStore(INTENT_PROGRESS_STORE), intentId)
        tx.objectStore(INTENTS_STORE).put(
          refreshed({ ...intent, waitingFor: null, failure: message }, steps),
        )
      }
      await done
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/** Cancels one step that a later change invalidated (deleted/relinked target). */
export const cancelIntentStep = (
  intentId: string,
  step: string,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo cancelar el objetivo de la vinculación.', async (db) => {
    const tx = db.transaction([INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const intent = (await requestToPromise(
        tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
      const progress = (await requestToPromise(
        progressStore.get(intentProgressId(intentId, step)) as IDBRequest<
          IntentProgressRecord | undefined
        >,
      )) as IntentProgressRecord | undefined
      if (intent && progress && (progress.state === 'pending' || progress.state === 'failed')) {
        progressStore.put({
          ...progress,
          state: 'cancelled',
          commandId: null,
          seq: null,
          claimedBy: null,
          claimedAt: null,
          lastError: null,
          updatedAt: new Date().toISOString(),
        } satisfies IntentProgressRecord)
        const steps = await readIntentSteps(progressStore, intentId)
        tx.objectStore(INTENTS_STORE).put(refreshed(intent, steps))
      }
      await done
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/**
 * Marks a dependency step confirmed when the read model already proves its
 * effect (the catalog reference exists), without inventing a command. A
 * still-queued, never-sent command for that step is removed in the same
 * transaction: sending it would only duplicate a confirmed effect.
 */
export const completeIntentStep = (
  intentId: string,
  step: string,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo confirmar la configuración de la vinculación.', async (db) => {
    const tx = db.transaction([COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
      const intent = (await requestToPromise(
        tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      const progress = (await requestToPromise(
        progressStore.get(intentProgressId(intentId, step)) as IDBRequest<
          IntentProgressRecord | undefined
        >,
      )) as IntentProgressRecord | undefined
      if (!intent || !progress || TERMINAL_STEP_STATES.has(progress.state)) {
        await done
        return
      }
      if (progress.seq !== null && progress.claimedBy === null) {
        const entry = (await requestToPromise(
          tx.objectStore(COMMANDS_STORE).get(progress.seq) as IDBRequest<OutboxEntry | undefined>,
        )) as OutboxEntry | undefined
        if (entry && !mayHaveLeft(entry)) tx.objectStore(COMMANDS_STORE).delete(entry.seq)
      }
      const now = new Date().toISOString()
      progressStore.put({
        ...progress,
        state: 'confirmed',
        seq: null,
        claimedBy: null,
        claimedAt: null,
        lastError: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      const steps = await readIntentSteps(progressStore, intentId)
      tx.objectStore(INTENTS_STORE).put(refreshed(intent, steps))
      await done
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/**
 * Reopens a step whose command disappeared before it could be acknowledged
 * (another tab sent and retired it, an interrupted cache absorption): its
 * outcome is unproven, so the owning module rebuilds it from current state.
 * Never called for a command that still exists in the queue.
 */
export const reopenIntentStep = (
  intentId: string,
  step: string,
): Effect.Effect<void, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo retomar la configuración de la vinculación.', async (db) => {
    const tx = db.transaction([INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
      const intent = (await requestToPromise(
        tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      const progress = (await requestToPromise(
        progressStore.get(intentProgressId(intentId, step)) as IDBRequest<
          IntentProgressRecord | undefined
        >,
      )) as IntentProgressRecord | undefined
      if (
        intent &&
        progress &&
        !TERMINAL_STEP_STATES.has(progress.state) &&
        progress.state !== 'failed' &&
        !intent.discardRequested
      ) {
        const now = new Date().toISOString()
        progressStore.put({
          ...progress,
          state: 'pending',
          commandId: null,
          seq: null,
          claimedBy: null,
          claimedAt: null,
          lastError: null,
          updatedAt: now,
        } satisfies IntentProgressRecord)
        const steps = await readIntentSteps(progressStore, intentId)
        tx.objectStore(INTENTS_STORE).put(
          refreshed({ ...intent, failure: null, waitingFor: null }, steps),
        )
      }
      await done
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/** Explicit retry: the same movement identity, a fresh command attempt. */
export const retryDurableIntent = (
  intentId: string,
): Effect.Effect<DurableIntentView | null, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo reintentar la vinculación.', async (db) => {
    const tx = db.transaction([INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const intentsStore = tx.objectStore(INTENTS_STORE)
      const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
      const intent = (await requestToPromise(
        intentsStore.get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      if (!intent) {
        await done
        return null
      }
      const now = new Date().toISOString()
      for (const step of await readIntentSteps(progressStore, intentId)) {
        if (step.state === 'failed' || step.state === 'cancelled') {
          progressStore.put({
            ...step,
            state: 'pending',
            commandId: null,
            seq: null,
            claimedBy: null,
            claimedAt: null,
            lastError: null,
            updatedAt: now,
          } satisfies IntentProgressRecord)
        }
      }
      const steps = await readIntentSteps(progressStore, intentId)
      const next = refreshed(
        { ...intent, failure: null, waitingFor: null, discardRequested: false },
        steps,
      )
      intentsStore.put(next)
      await done
      return { intent: next, steps }
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

/**
 * Cancels the remaining cancellable work. Confirmed effects are kept; a
 * command already claimed/sent is not declared cancelled — it is left for an
 * idempotent reconciliation and the intent stays visibly in progress.
 */
export const discardDurableIntent = (
  intentId: string,
): Effect.Effect<DiscardIntentResult | null, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo descartar la vinculación.', async (db) => {
    const tx = db.transaction([COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const result = await writeDiscard(tx, intentId)
      await done
      return result
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

async function writeDiscard(
  tx: IDBTransaction,
  intentId: string,
): Promise<DiscardIntentResult | null> {
  const intentsStore = tx.objectStore(INTENTS_STORE)
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  const commandStore = tx.objectStore(COMMANDS_STORE)
  const intent = (await requestToPromise(
    intentsStore.get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  if (!intent) return null
  const now = new Date().toISOString()
  let cancelled = 0
  let kept = 0
  let reconciling = 0
  for (const step of await readIntentSteps(progressStore, intentId)) {
    if (step.state === 'confirmed') {
      kept += 1
      continue
    }
    if (step.state === 'cancelled') continue
    if (step.state === 'pending' || step.state === 'failed') {
      progressStore.put({
        ...step,
        state: 'cancelled',
        commandId: null,
        seq: null,
        claimedBy: null,
        claimedAt: null,
        lastError: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      cancelled += 1
      continue
    }
    const entry =
      step.seq === null
        ? undefined
        : ((await requestToPromise(
            commandStore.get(step.seq) as IDBRequest<OutboxEntry | undefined>,
          )) as OutboxEntry | undefined)
    if (!entry) {
      // Nothing is left to cancel: the command was already retired.
      progressStore.put({
        ...step,
        state: 'cancelled',
        commandId: null,
        seq: null,
        claimedBy: null,
        claimedAt: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      cancelled += 1
      continue
    }
    const sent = mayHaveLeft(entry) || step.claimedBy !== null || step.state === 'sending'
    if (sent) {
      progressStore.put({
        ...step,
        state: 'sending',
        claimedBy: null,
        claimedAt: null,
        updatedAt: now,
      } satisfies IntentProgressRecord)
      reconciling += 1
      continue
    }
    // Never sent: safe to cancel locally in this same transaction.
    commandStore.delete(entry.seq)
    progressStore.put({
      ...step,
      state: 'cancelled',
      commandId: null,
      seq: null,
      claimedBy: null,
      claimedAt: null,
      updatedAt: now,
    } satisfies IntentProgressRecord)
    cancelled += 1
  }
  const steps = await readIntentSteps(progressStore, intentId)
  intentsStore.put(
    refreshed(
      {
        ...intent,
        discardRequested: reconciling > 0,
        failure: reconciling > 0 ? intent.failure : null,
      },
      steps,
    ),
  )
  return { finalized: reconciling === 0, cancelled, kept, reconciling }
}

/**
 * Pending work as the user understands it: queued commands plus unresolved
 * intents that have no live command (counting both would double count a link
 * that already published its commands).
 */
export const countDurableWork = (): Effect.Effect<number, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo contar el trabajo pendiente.', async (db) => {
    const tx = db.transaction([COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE], 'readonly')
    const entries = (await requestToPromise(
      tx.objectStore(COMMANDS_STORE).getAll() as IDBRequest<OutboxEntry[]>,
    )) as OutboxEntry[]
    const intents = (await requestToPromise(
      tx.objectStore(INTENTS_STORE).getAll() as IDBRequest<DurableIntentRecord[]>,
    )) as DurableIntentRecord[]
    const progress = (await requestToPromise(
      tx.objectStore(INTENT_PROGRESS_STORE).getAll() as IDBRequest<IntentProgressRecord[]>,
    )) as IntentProgressRecord[]
    await txDone(tx)
    let total = entries.length
    for (const intent of intents) {
      if (!isUnresolvedIntent(intent)) continue
      if (entries.some((entry) => entry.intent?.intentId === intent.id)) continue
      const hasRemainingWork = progress.some(
        (step) =>
          step.intentId === intent.id &&
          (step.state === 'pending' ||
            step.state === 'queued' ||
            step.state === 'sending' ||
            step.state === 'failed'),
      )
      if (hasRemainingWork) total += 1
    }
    return total
  })

/**
 * Drops the work saved before `instant` (the user deleted the data it belongs
 * to) and tells whether any of it was still waiting. A command follows its
 * intent, whose recovery may have queued it again later. Whatever has no
 * readable date stays.
 */
export const discardWorkBefore = (
  instant: number,
): Effect.Effect<boolean, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudieron descartar los cambios anteriores.', async (db) => {
    const tx = db.transaction(
      [COMMANDS_STORE, MOVEMENT_PUBLICATIONS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE],
      'readwrite',
    )
    const commandStore = tx.objectStore(COMMANDS_STORE)
    const publicationStore = tx.objectStore(MOVEMENT_PUBLICATIONS_STORE)
    const intentsStore = tx.objectStore(INTENTS_STORE)
    const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
    const isOld = (date: string) => Date.parse(date) < instant
    let pending = false

    const intents = await requestToPromise(
      intentsStore.getAll() as IDBRequest<DurableIntentRecord[]>,
    )
    const oldIntents = new Map(intents.map((intent) => [intent.id, isOld(intent.createdAt)]))
    for (const intent of intents) {
      if (!oldIntents.get(intent.id)) continue
      pending ||= isUnresolvedIntent(intent)
      intentsStore.delete(intent.id)
    }
    const progress = await requestToPromise(
      progressStore.getAll() as IDBRequest<IntentProgressRecord[]>,
    )
    for (const step of progress) {
      if (oldIntents.get(step.intentId)) progressStore.delete(step.id)
    }
    const entries = await requestToPromise(commandStore.getAll() as IDBRequest<OutboxEntry[]>)
    for (const entry of entries) {
      const old = (entry.intent && oldIntents.get(entry.intent.intentId)) ?? isOld(entry.enqueuedAt)
      if (!old) continue
      pending = true
      commandStore.delete(entry.seq)
    }
    const publications = await requestToPromise(
      publicationStore.getAll() as IDBRequest<MovementPublicationRecord[]>,
    )
    for (const publication of publications) {
      if (isOld(publication.updatedAt)) publicationStore.delete(publication.id)
    }
    await txDone(tx)
    return pending
  })

/**
 * Forgets one settled intent and its progress. The caller must be sure the
 * intent can no longer prevent a duplicate financial action (a confirmed
 * recurrence whose pending is already confirmed and linked). One with a failure
 * or a step still to do keeps its record on purpose. Nothing is deleted while a
 * queued command still references the intent.
 */
export const deleteDurableIntent = (
  intentId: string,
): Effect.Effect<boolean, ClientStorageError, ClientStorage> =>
  withQueueDb('No se pudo retirar la intención confirmada.', async (db) => {
    const tx = db.transaction([COMMANDS_STORE, INTENTS_STORE, INTENT_PROGRESS_STORE], 'readwrite')
    const done = txDone(tx)
    done.catch(() => undefined)
    try {
      const intent = (await requestToPromise(
        tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
      )) as DurableIntentRecord | undefined
      const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
      const steps = await readIntentSteps(progressStore, intentId)
      const settled =
        intent?.failure === null && steps.every((step) => TERMINAL_STEP_STATES.has(step.state))
      if (!intent || !(settled || TERMINAL_INTENT_STATES.has(intent.state))) {
        await done
        return false
      }
      const entries = (await requestToPromise(
        tx.objectStore(COMMANDS_STORE).getAll() as IDBRequest<OutboxEntry[]>,
      )) as OutboxEntry[]
      if (entries.some((entry) => entry.intent?.intentId === intentId)) {
        await done
        return false
      }
      for (const step of steps) progressStore.delete(step.id)
      tx.objectStore(INTENTS_STORE).delete(intentId)
      await done
      return true
    } catch (error) {
      abortQuietly(tx)
      throw error
    }
  })

async function readIntentSteps(
  store: IDBObjectStore,
  intentId: string,
): Promise<IntentProgressRecord[]> {
  const all = (await requestToPromise(
    store.getAll() as IDBRequest<IntentProgressRecord[]>,
  )) as IntentProgressRecord[]
  return all.filter((step) => step.intentId === intentId)
}

function abortQuietly(tx: IDBTransaction): void {
  try {
    tx.abort()
  } catch {
    // The transaction may already be finished; the original error wins.
  }
}

// -- low-level helpers shared with the movement publication transaction (#489/#490) --
// These two live here, not in movement-publication, even though that module
// is their only caller: they read and refresh intent records with this
// module's own steps/derived-state logic, inside the caller's transaction.
// Moving them would move that logic (or invert the ownership) for the sake
// of hiding an `IDBTransaction` parameter that is the transaction's join key.

export interface IntentPublicationSlot {
  intent: DurableIntentRecord
  progress: IntentProgressRecord
}

/**
 * Reads the intent step a movement publication is about to advance. Returns
 * `null` when the intent does not exist or the step is not publishable, which
 * the caller reports as `skipped` without writing a command.
 */
export async function readPublishableIntentStep(
  tx: IDBTransaction,
  intentId: string,
  step: string,
): Promise<IntentPublicationSlot | null> {
  const intent = (await requestToPromise(
    tx.objectStore(INTENTS_STORE).get(intentId) as IDBRequest<DurableIntentRecord | undefined>,
  )) as DurableIntentRecord | undefined
  if (!intent || intent.failure !== null || intent.discardRequested) return null
  const progress = (await requestToPromise(
    tx.objectStore(INTENT_PROGRESS_STORE).get(intentProgressId(intentId, step)) as IDBRequest<
      IntentProgressRecord | undefined
    >,
  )) as IntentProgressRecord | undefined
  if (!progress || progress.state !== 'pending') return null
  return { intent, progress }
}

/** Marks a published step as queued and refreshes the intent state, same tx. */
export async function markIntentStepQueued(
  tx: IDBTransaction,
  slot: IntentPublicationSlot,
  commandId: string,
  seq: number,
): Promise<void> {
  const now = new Date().toISOString()
  const progressStore = tx.objectStore(INTENT_PROGRESS_STORE)
  progressStore.put({
    ...slot.progress,
    state: 'queued',
    commandId,
    seq,
    attempt: slot.progress.attempt + 1,
    lastError: null,
    claimedBy: null,
    claimedAt: null,
    updatedAt: now,
  } satisfies IntentProgressRecord)
  const steps = await readIntentSteps(progressStore, slot.intent.id)
  tx.objectStore(INTENTS_STORE).put(refreshed({ ...slot.intent, waitingFor: null }, steps))
}
