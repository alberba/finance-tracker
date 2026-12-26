import { Cause, Data, Effect } from 'effect'
import { defineStore, getActivePinia } from 'pinia'
import { computed, onScopeDispose, shallowRef } from 'vue'

import { DEMO_USER_ID, isReadOnlyDemoActive } from '../lib/client/demo-source'
import {
  addUnsaved,
  rowKey,
  rowName,
  unsavedChange,
  unsavedNotice as describeUnsaved,
  type UnsavedChange,
} from '../lib/client/unsaved-changes'
import type { DroppedAdvance } from '../scripts/subscriptions'
import { useToast } from '../composables/useToast'
import {
  clear as clearOutbox,
  discard as discardOutboxEntry,
  enqueue,
  enqueueAll,
  findPendingCreate,
  InvalidCommandError,
  isRebasable,
  listAll as listOutbox,
  forgetOwnEdits,
  markBeforeRestore,
  mayHaveLeft,
  peekBatch,
  rebase as rebaseOutbox,
  recordFailure,
  amendPendingCreate,
  type OutboxCommandInput,
  type EditContext,
  type OutboxEntry,
  type PendingCreateMatch,
  type RebaseTarget,
} from '../lib/client/outbox'
import {
  acceptDurableIntent as acceptDurableIntentPrimitive,
  acceptOrReadDurableIntent,
  adoptIntentResolution as adoptIntentResolutionPrimitive,
  cancelIntentStep as cancelIntentStepPrimitive,
  claimIntentCommands,
  commitIntentCommands,
  completeIntentStep as completeIntentStepPrimitive,
  countDurableWork,
  deleteDurableIntent,
  discardDurableIntent,
  discardWorkBefore,
  type AdoptIntentResolutionInput,
  type AdoptIntentResolutionResult,
  type AppliedEdit,
  type DiscardIntentResult,
  failDurableIntent as failDurableIntentPrimitive,
  isUnresolvedIntent,
  listDurableIntents,
  markIntentWaiting as markIntentWaitingPrimitive,
  publishIntentCommands as publishIntentCommandsPrimitive,
  releaseIntentClaims,
  reopenIntentStep as reopenIntentStepPrimitive,
  retryDurableIntent,
  SETTINGS_ROW,
  type AcceptDurableIntentInput,
  type DurableIntentView,
  type IntentCommandInput,
  type IntentCommandOutcome,
  type IntentWaitReason,
  type PlainCommandResolution,
  type PublishIntentCommandsResult,
  type ReplacedRow,
  type RetireTransactionInput,
} from '../lib/client/durable-intents'
import {
  isSubscriptionCharge,
  movementPublicationWriterId,
  publishMovementCommands as publishMovementCommandsPrimitive,
  readMovementPublications as readMovementPublicationsPrimitive,
  type MovementPublicationInput,
  type MovementPublicationRecord,
  type MovementPublicationResult,
} from '../lib/client/movement-publication'
import {
  advanceReadModel,
  getCachedSettings,
  getRevision as getCachedRevision,
  loadCachedReadModel,
  discardReadModelCache,
  saveReadModel,
  setCachedSettings,
} from '../lib/client/idb-cache'
import {
  readJson,
  sendWithinSilence,
  ClientJsonError,
  type ClientHttp,
  type ClientNetworkError,
} from '../lib/client/http'
import { resetLinkTargets } from '../lib/client/link-targets'
import {
  createClientRuntime,
  runDetachedEffect,
  type ClientRuntime,
  type ClientRuntimeServices,
} from '../lib/client/runtime'
import { ClientStorage, type ClientStorageError } from '../lib/client/storage'
import {
  applyPendingCommands,
  applyRemoteChanges,
  emptyReadModel,
  heldSettings,
  holdsSameRows,
  parseSyncBootstrap,
  settingsStillHold,
  stillHolds,
  SYNC_COLLECTIONS,
  type RemoteChange,
} from '../lib/client/sync-read-model'
import {
  reloadPage,
  watchPageReturn,
  watchSyncConnection,
  withSyncLock,
} from '../lib/client/sync-connection'
import type { State, Transaction } from '../scripts/types'
import { todayISO } from '../scripts/utils'
import { projectSyncState, type SyncBootstrap } from '../lib/client/state-projection'
import { noteBootstrapEtag, takeEarlyBootstrap } from '../lib/client/early-bootstrap'
import { forgetMarket, recallQuotes, type RememberedQuote } from '../lib/client/market-memory'
import { closeLocalNotes, wipeAllClientData } from '../lib/client/wipe'
import { budgetCellKey } from '../lib/budget-cells'
import { snapshotMonthKey } from '../lib/wealth-snapshots'
import { Unattended } from '../lib/client/unattended'
import { UnsavedRows } from '../lib/client/unsaved-rows'
import { quoteSourceKey } from '../domain/investment/symbol-matching'
import { oldestFirst } from '../domain/transactions/order'
import { useFinancialStateStore } from './financial-state'
import {
  NATURAL_KEYS,
  type CommandResolution,
  type CommandStatus,
  type DecodedPendingMovement,
  type DecodedTransaction,
  type SyncEntityType,
} from '../lib/server/sync/command-schemas'

export type ConnectionState = 'online' | 'offline'
export type SyncStatus = 'idle' | 'syncing' | 'error'

/**
 * Shape of one entry in `POST /api/sync`'s `results` array
 * (`CommandOutcome` in `src/lib/server/sync/apply-command.ts`).
 *
 * Fix: `status` previously used a client-invented vocabulary
 * (`'ok' | 'error' | 'skipped'`) that the server never actually sends —
 * `apply-command.ts`'s real `CommandStatus` is `'applied' | 'not_found' |
 * 'noop'` (plus the shared `'conflict'`, which is why conflicts alone
 * worked). Every successful command therefore fell through to the `else`
 * branch below and was recorded as a failure forever: it never got
 * acknowledged out of the outbox, and (worse) its result was never cached, so no entity this device didn't itself just create ever gained a
 * server id/version in `cacheDb` — silently breaking every downstream
 * per-entity cache lookup for anything but same-command-cycle
 * self-reference. (Since #624 those lookups are gone altogether: intentions
 * carry the id and the version the `State` carries.)
 * `currentVersion`/`message` (present on `conflict`/`not_found`) are also
 * added here to match the real payload.
 */
interface SyncCommandResult {
  commandId: string
  status: CommandStatus
  entityType?: string
  entityId?: string
  entity?: unknown
  revision?: number
  currentVersion?: number
  message?: string
  /** Canonical occurrence/Movement ids when the server resolved one (#657/#658). */
  occurrenceId?: string
  transactionId?: string
  resolution?: CommandResolution
  /** The server had already applied it: `entity` is the row as it was then. */
  replayed?: boolean
}

/** A decoded Movement row plus whether its provider owns its financial fields. */
export type ServerTransactionRow = DecodedTransaction & { providerGoverned: boolean }

/**
 * The resolution a command outcome can adopt: only explicit canonical fields
 * of a pending occurrence command, and never a derived id. A fulfilled
 * occurrence outcome is a handled success even when the HTTP status is a
 * version conflict with both canonical ids present.
 */
function adoptableResolution(
  command: OutboxEntry['command'],
  result: SyncCommandResult,
): CommandResolution | undefined {
  if (!('entityType' in command) || command.entityType !== 'pendingMovement') return undefined
  const resolution = result.resolution
  if (!resolution) return undefined
  if (result.status === 'applied' || result.status === 'noop') return resolution
  if (result.status === 'conflict' && resolution.transactionId) return resolution
  return undefined
}

function commandOldOccurrenceId(command: OutboxEntry['command']): string | null {
  if (!('entityType' in command) || command.entityType !== 'pendingMovement') return null
  if (command.action === 'create') {
    const id = (command.data as { id?: unknown }).id
    return typeof id === 'string' && id ? id : null
  }
  if (command.action === 'update' || command.action === 'remove') return command.entityId || null
  return null
}

function commandOldTransactionId(command: OutboxEntry['command']): string | null {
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

/** A sync step that could not name a storage or transport error of its own. */
export class SyncError extends Data.TaggedError('SyncError')<{ readonly message: string }> {}

/** Everything the sync engine needs, provided by the per-user client runtime. */
type ClientServices = ClientHttp | ClientStorage
type SyncEffect<A, E = never> = Effect.Effect<A, E, ClientServices>

/** Errors any sync step can surface; every one of them is already a message for the UI. */
type SyncFailure = SyncError | ClientStorageError | ClientNetworkError | ClientJsonError

export const SESSION_EXPIRED_MESSAGE =
  'Sesión caducada. Tus cambios se guardan en este dispositivo.'

const RETRY_BASE_DELAY_MS = 1000
const RETRY_MAX_DELAY_MS = 30_000
/** Refusals over one version after which an intent step stops being sent on its own. */
const MAX_REFUSALS_PER_VERSION = 5

type ShownCollection =
  | 'accounts'
  | 'budgetCells'
  | 'categories'
  | 'goals'
  | 'instruments'
  | 'subscriptions'
  | 'transactions'
  | 'wealthSnapshots'
type ShownRows = {
  collection: ShownCollection
  /** Row ids; for a budget cell or a month's balances, its natural key. */
  ids: ReadonlySet<string>
  /** Settles once the write is in the outbox, or could not be. */
  landed: Promise<unknown>
  /** Its rows that were not saved, by this write or by an earlier one it found on its way. */
  unsaved: Promise<ReadonlySet<string>>
}

function shownRowId(row: State[ShownCollection][number]): string {
  if ('balances' in row) return snapshotMonthKey(row.year, row.month)
  return 'categoryId' in row && 'year' in row
    ? budgetCellKey(row.categoryId, row.year, row.month)
    : row.id
}

/** Whether the row a `create` was applied to kept a balance another device had put there. */
function keepsOthersBalances(created: Record<string, unknown>, row: unknown): boolean {
  type Balances = { balances?: Array<{ accountId: string; balance: number }> }
  const mine = (created as Balances).balances ?? []
  return ((row as Balances).balances ?? []).some(
    ({ accountId, balance }) =>
      !mine.some((item) => item.accountId === accountId && item.balance === balance),
  )
}

/**
 * Leaves these rows of `next` as `shown`, the live State, has them: those it no longer has were
 * deleted by the user and stay deleted.
 */
function keepShown<K extends ShownCollection>(
  next: State,
  shown: State,
  collection: K,
  ids: ReadonlySet<string>,
): void {
  const kept = new Map(
    (shown[collection] as Array<State[K][number]>)
      .filter((row) => ids.has(shownRowId(row)))
      .map((row) => [shownRowId(row), row]),
  )
  const rows = (next[collection] as Array<State[K][number]>).flatMap((row) => {
    const id = shownRowId(row)
    if (!ids.has(id)) return [row]
    const live = kept.get(id)
    kept.delete(id)
    return live ? [live] : []
  })
  next[collection] = [...rows, ...kept.values()] as State[K]
  if (collection === 'transactions') next.transactions.sort(oldestFirst)
}

export const useSyncStore = defineStore('sync', () => {
  // Late async renders must reach this store's own Pinia, not whichever is active by then.
  const ownPinia = getActivePinia()
  const { showToast } = useToast()

  const userId = shallowRef<string | null>(null)
  const email = shallowRef<string | null>(null)
  const connection = shallowRef<ConnectionState>(
    typeof navigator === 'undefined' || navigator.onLine ? 'online' : 'offline',
  )
  const syncStatus = shallowRef<SyncStatus>('idle')
  /** When the server last confirmed this device holds its latest revision. */
  const lastCheckedAt = shallowRef<number | null>(null)
  const revision = shallowRef(0)
  const pendingCount = shallowRef(0)
  const lastError = shallowRef<string | null>(null)
  /** What the server refused for good, until the person closes the notice that says so. */
  const unsavedChanges = shallowRef<UnsavedChange[]>([])
  /** What the rows other devices removed were called, for a change to one still queued here. */
  const removedNames = new Map<string, string>()
  const unsavedNotice = computed(() => describeUnsaved(unsavedChanges.value))
  /** The server answered 401: edits keep queueing here, but nothing is asked or sent. */
  const sessionExpired = shallowRef(false)
  /** Durable intents: instrument links, confirmations and rule writes (#490/#492/#493). */
  const intents = shallowRef<DurableIntentView[]>([])
  const failedIntentCount = computed(
    () =>
      intents.value.filter(
        (view) =>
          isUnresolvedIntent(view.intent) &&
          (view.intent.failure !== null || view.steps.some((step) => step.state === 'failed')),
      ).length,
  )

  /**
   * The client runtime owns the IndexedDB handles (ADR-0006). Created on
   * `init` for the signed-in user and disposed on logout.
   */
  let runtime: ClientRuntime | null = null
  let flushing = false
  // See `flush()`'s doc comment for why this exists.
  let flushAgainRequested = false
  /** Batches posted to `/api/sync`: a bootstrap cycle that sent none has nothing new to pull back. */
  let postedBatches = 0
  /** Complete reads of the server's state, and what had been posted when the last one ended. */
  let downloads = 0
  let postedAtDownload = 0
  function noteDownload(): void {
    downloads += 1
    postedAtDownload = postedBatches
  }
  /** Intent steps the server refused for their version, and how many times over the same one. */
  const refusedVersions = new Map<string, { baseVersion: number; times: number }>()
  /** What to say of the changes that met another device's: that one was replaced, or combined. */
  let versionNotice: OutboxEntry['reapplied'] | null = null
  function noteVersion(outcome: NonNullable<OutboxEntry['reapplied']>): void {
    if (versionNotice !== 'replaced') versionNotice = outcome
  }
  function sayVersionNotice(): void {
    if (!versionNotice) return
    showToast(
      versionNotice === 'replaced'
        ? 'Tu cambio se ha aplicado sobre una versión más reciente.'
        : 'Tu cambio se ha combinado con una versión más reciente.',
    )
    versionNotice = null
  }
  let retryAttempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let initialized = false
  let initializing: Promise<void> | null = null
  let synchronizing: Promise<void> | null = null
  let syncAgainRequested = false
  let readModel: SyncBootstrap | null = null
  /** The bootstrap `readModel` still copies exactly; `null` once anything was folded into it. */
  let readModelEtag: string | null = null
  /** What the page showed when it could load nothing, neither from this device nor the server. */
  let shownUnloaded: State | null = null
  /** The last prices this device saw, shown until the first quotes of this page arrive. */
  let rememberedQuotes: Record<string, RememberedQuote> = {}
  /** Settings on screen whose command is still on its way to the outbox, oldest first. */
  const unqueuedSettings = new Set<Partial<State>>()
  /** Rows the State already shows whose command is still on its way to the outbox. */
  const unqueuedRows = new Set<ShownRows>()
  /** Rows the server already had under another id: what still names them by ours goes there. */
  const adoptedIds = new Map<string, string>()
  /** The State was last left over a queue with work: another tab may send it and have it rejected. */
  let showsQueued = false
  let onReadable: (() => void) | null = null
  /** This page shows the device's copy and has not heard from the server yet. */
  const startupPending = shallowRef(false)
  /** A fresh client re-reads the full model once; the cache only covers failures. */
  let readModelStale = false
  /** A batch just confirmed a private quote configuration (#491). */
  let configurationConfirmed = false
  /** Advances a conflict dropped, with the server's version then. */
  let droppedAdvances: Array<DroppedAdvance & { version: number | undefined }> = []
  /** Some are still to be worked out again, once the other device's changes are in. */
  let advancesDue = false
  /** The day whose due charges are already made: with the app open, the next one brings its own. */
  let chargedOn = ''
  /** The same for the rules. Opening the app generates its own once it has loaded (`app.ts`). */
  let rulesRefreshedOn = ''
  /** The day a failed write to this device was told; empty once one works. */
  let storageFailureToldOn = ''
  let stopConnection: (() => void) | null = null
  let recheckingSession = false

  function stop(): void {
    stopConnection?.()
    stopConnection = null
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
  }
  onScopeDispose(stop)

  /** Tells the page, once, that the State has something true to show. */
  function announceReadable(): void {
    onReadable?.()
    onReadable = null
  }

  function setReadModelEtag(etag: string | null): void {
    readModelEtag = etag
    noteBootstrapEtag(userId.value, etag)
  }

  /** This user's local storage is open: enough to read, write and queue. */
  function isReady(): boolean {
    return runtime !== null && userId.value !== null
  }

  /** Whether a request may go out; `connection` is checked apart. */
  function canReachServer(): boolean {
    return isReady() && !sessionExpired.value
  }

  /**
   * El segundo adapter (#606): el usuario `demo` usa la misma cola y el mismo
   * modelo de lectura, pero su bootstrap es el de ejemplo y nunca hay red.
   */
  function isLocalDemo(): boolean {
    return userId.value === DEMO_USER_ID
  }

  async function demoReadModel(): Promise<SyncBootstrap> {
    // Only the demo downloads its 230 KB of sample data.
    const [{ demoBootstrapAt }, { default: demoBootstrap }] = await Promise.all([
      import('../lib/client/demo-bootstrap'),
      import('../data/demo-bootstrap.json'),
    ])
    // The demo adapter enters by the same decoder as the network (#620).
    return parseSyncBootstrap(demoBootstrapAt(demoBootstrap, new Date()))
  }

  /**
   * Runs one internal effect at this store's edge (a Pinia action). The
   * runtime is captured once so a logout during an in-flight step rejects
   * instead of running against a disposed storage layer.
   */
  function run<A, E>(effect: SyncEffect<A, E>): Promise<A> {
    const active = runtime
    if (!active) {
      return Promise.reject(new SyncError({ message: 'La sincronización no está iniciada.' }))
    }
    return active.run(effect)
  }

  /**
   * The store edge for an intention effect (#625): a domain-store action
   * hands its effect here and gets a promise back, so components and
   * composables keep calling store actions as before and never execute
   * effects themselves. Without a per-user runtime the effect runs
   * detached — the sync primitives below then answer their not-ready
   * value without touching storage, and a service-free effect (a test
   * double) still runs.
   */
  async function runEffect<A, E>(effect: Effect.Effect<A, E, ClientRuntimeServices>): Promise<A> {
    const active = runtime
    if (!active) return runDetachedEffect(effect as Effect.Effect<A, E>)
    return active.run(effect)
  }

  /**
   * Runs an intention effect and, when it fails, shows the typed failure
   * the way this store has always shown a failed enqueue (ADR-0006, #625):
   * the intention's `InvalidCommandError`/`ClientStorageError` arrives
   * here typed and this store decides how to present it, then the caller
   * gets `fallback` — the value the old promise wrapper returned — so a
   * fire-and-forget intention never becomes an unhandled rejection.
   */
  async function runIntention<A, E>(
    effect: Effect.Effect<A, E, ClientRuntimeServices>,
    fallback: A,
  ): Promise<A> {
    try {
      return await runEffect(effect)
    } catch (error) {
      surfaceEnqueueError(error)
      return fallback
    }
  }

  /**
   * Queues a settings patch the State already shows. Until the command is in
   * the outbox no render can know about it, and one that lands in between (the
   * answer to an earlier command) would put the old value back for a moment:
   * the setup went back a step and lost what was being typed.
   */
  async function queueShownSettings<A>(
    patch: Partial<State>,
    write: Effect.Effect<A, unknown, ClientRuntimeServices>,
  ): Promise<A | undefined> {
    unqueuedSettings.add(patch)
    try {
      return await runIntention<A | undefined, unknown>(write, undefined)
    } finally {
      unqueuedSettings.delete(patch)
    }
  }

  /**
   * Queues a write of rows the State already shows as added, changed or deleted. Their command
   * first waits for what it references (an account, a category, an instrument) and is built from
   * the State, so a render that lands in between (the answer to an earlier command, another
   * device's change) must leave those rows as they are. Writes of the same row reach the outbox
   * in the order they were made: each waits for the earlier ones still on their way, and learns
   * which of its rows those left unsaved (`write` answers `false` when it was not saved).
   */
  async function queueShown<A>(
    collection: ShownCollection,
    ids: readonly string[],
    write: (unsaved: ReadonlySet<string>) => Promise<A>,
  ): Promise<A> {
    const earlier = [...unqueuedRows].filter(
      (rows) => rows.collection === collection && ids.some((id) => rows.ids.has(id)),
    )
    const before = Promise.all(earlier.map((rows) => rows.unsaved)).then(
      (rows) => new Set(rows.flatMap((unsaved) => [...unsaved])),
    )
    const landed = earlier.length ? before.then(write) : write(new Set())
    const unsaved = Promise.all([
      before,
      landed.then(
        (result) => result === false,
        () => true,
      ),
    ]).then(([rows, failed]) => (failed ? new Set([...rows, ...ids]) : rows))
    const shown = { collection, ids: new Set(ids), landed, unsaved }
    unqueuedRows.add(shown)
    try {
      return await landed
    } finally {
      unqueuedRows.delete(shown)
    }
  }

  /** `runIntention` for an intention over rows the State already shows (`queueShown`). */
  function publishShown<A, E>(
    collection: ShownCollection,
    ids: readonly string[],
    effect: Effect.Effect<A, E, ClientRuntimeServices>,
    fallback: A,
  ): Promise<A> {
    return queueShown(collection, ids, (unsaved) =>
      runIntention(effect.pipe(Effect.provideService(UnsavedRows, unsaved)), fallback),
    )
  }

  function identityHeaders(): Record<string, string> {
    return userId.value ? { 'X-Finance-User-Id': userId.value } : {}
  }

  function failSync(message: string): Effect.Effect<never, SyncError> {
    return Effect.fail(new SyncError({ message }))
  }

  function rejectExpiredSession(response: Response): Effect.Effect<void, SyncError> {
    if (response.status !== 401) return Effect.void
    sessionExpired.value = true
    stop()
    stopConnection = watchPageReturn(() => void recheckSession())
    return failSync(SESSION_EXPIRED_MESSAGE)
  }

  /**
   * The user may have signed in again from another tab. The request names this
   * tab's user, so anyone else's session answers 401 and changes nothing.
   */
  async function recheckSession(): Promise<void> {
    if (recheckingSession || !isReady()) return
    recheckingSession = true
    const checked = runtime
    try {
      const response = await run(sendWithinSilence('/api/session', { headers: identityHeaders() }))
      if (response.ok && runtime === checked && sessionExpired.value) await resumeSession()
    } catch {
      // No network: the next return to the page asks again.
    } finally {
      recheckingSession = false
    }
  }

  /** Keeps every durable record and picks the work up where the 401 left it. */
  async function resumeSession(): Promise<void> {
    sessionExpired.value = false
    if (!isLocalDemo()) installConnectionWatcher()
    await run(refreshIntentState().pipe(Effect.orElseSucceed(() => undefined)))
    await run(resumeIntents())
    await syncNow({ full: true })
  }

  function renderReadModel(): SyncEffect<void, ClientStorageError> {
    return Effect.gen(function* () {
      if (!readModel || !isReady()) return
      const nextState = yield* projectSaved(readModel)
      // The projection already normalized this state once; installing it
      // must not normalize it again (#605).
      useFinancialStateStore(ownPinia).replaceState(nextState)
    })
  }

  /**
   * Puts back on screen what is saved, after a change that could not be: the read model and the
   * queue, without that change but with later ones still on their way. A page that loaded nothing
   * goes back to what it showed then, plus whatever its queue holds.
   *
   * A row with a later change on its way stays as shown, and that change carries only its own
   * fields: once queued, a second pass takes the lost one off the screen.
   */
  async function repaintSaved(): Promise<void> {
    const onTheirWay = new Set(unqueuedRows)
    try {
      if (readModel) return await runEffect(renderReadModel())
      const unloaded = shownUnloaded
      if (!unloaded) return
      const saved = await runEffect(projectSaved(emptyReadModel()))
      useFinancialStateStore(ownPinia).commitState((draft) =>
        Object.assign(draft, saved, {
          categories: [
            ...unloaded.categories.filter(({ id }) => !saved.categories.some((c) => c.id === id)),
            ...saved.categories,
          ],
        }),
      )
    } catch (error) {
      lastError.value = errorMessage(error, 'No se pudo leer lo guardado.')
    } finally {
      // Also those that arrived while the queue was being read.
      for (const rows of unqueuedRows) onTheirWay.add(rows)
      if (onTheirWay.size)
        void Promise.allSettled([...onTheirWay].map(({ landed }) => landed)).then(repaintSaved)
    }
  }

  /** The State of `model` with the queue over it and the writes still on their way as shown. */
  function projectSaved(model: SyncBootstrap): SyncEffect<State, ClientStorageError> {
    return Effect.gen(function* () {
      // Read before the queue: a patch may reach it while it is being listed.
      const unqueued = [...unqueuedSettings]
      const unqueuedAtStart = [...unqueuedRows]
      const pending = isReady() ? yield* listOutbox() : []
      const projected = pending.length
        ? applyPendingCommands(
            model,
            pending.map((entry) => entry.command),
          )
        : model
      const financialStateStore = useFinancialStateStore(ownPinia)
      const nextState = projectSyncState(projected, financialStateStore.year)
      // Live prices are transient; a settings acknowledgement must not erase
      // them. Carry them only while the source still identifies the same quote.
      for (const instrument of nextState.instruments) {
        if (nextState.quotes[instrument.id]) continue
        const source = quoteSourceKey(instrument)
        const previous = financialStateStore.instruments.find((row) => row.id === instrument.id)
        const live =
          previous && quoteSourceKey(previous) === source
            ? financialStateStore.quotes[instrument.id]
            : undefined
        const remembered = rememberedQuotes[instrument.id]
        const quote = live ?? (remembered?.source === source ? remembered.quote : undefined)
        if (quote) nextState.quotes[instrument.id] = quote
      }
      for (const patch of new Set([...unqueued, ...unqueuedSettings]))
        Object.assign(nextState, patch)
      for (const { collection, ids } of new Set([...unqueuedAtStart, ...unqueuedRows]))
        keepShown(nextState, financialStateStore.state, collection, ids)
      showsQueued = pending.length > 0
      return nextState
    })
  }

  /** The version of a recurring rule the server last confirmed to this device. */
  function confirmedRuleVersion(ruleId: string): number | undefined {
    return readModel?.recurringRules.find((rule) => rule.id === ruleId)?.version
  }

  /** Whether the server's copy on this device has this row, or its `create` is still queued here. */
  function serverMayHaveEffect(
    entityType: SyncEntityType,
    id: string | null | undefined,
  ): SyncEffect<boolean, ClientStorageError> {
    return Effect.gen(function* () {
      if (!readModel || !id) return true
      const rows = readModel[SYNC_COLLECTIONS[entityType]] as unknown as Array<{ id?: string }>
      if (rows.some((row) => row.id === id)) return true
      return (yield* peekPendingCreateEffect(entityType, (data) => data.id === id)) !== null
    })
  }

  /** Reads the durable intents and their work count without rendering anything. */
  function refreshIntentState(): SyncEffect<void, ClientStorageError> {
    return Effect.gen(function* () {
      intents.value = yield* listDurableIntents()
      pendingCount.value = yield* countDurableWork()
    })
  }

  /**
   * The server-confirmed occurrence for a pending confirmation (#658): by its
   * own id or, when the local occurrence never reached the server, by the
   * canonical natural key `(ruleId, dueDate)`. Returns the server's row with
   * its canonical ids; it never derives an id.
   */
  function serverPendingMovementEffect(
    pendingId: string,
    ruleId: string,
    dueDate: string,
  ): SyncEffect<DecodedPendingMovement | null> {
    return Effect.sync(() => {
      const rows = readModel?.pendingMovements ?? []
      const direct = rows.find((row) => row.id === pendingId)
      if (direct) return direct
      return rows.find((row) => row.ruleId === ruleId && row.occurrenceDate === dueDate) ?? null
    })
  }

  /** A decoded Movement row from the read model and its provider provenance. */
  function serverTransactionEffect(id: string): SyncEffect<ServerTransactionRow | null> {
    return Effect.sync(() => {
      const row = readModel?.transactions.find((item) => item.id === id)
      if (!row) return null
      const linked = (readModel?.movementLinks ?? []).some((link) => link.transactionId === id)
      return { ...row, providerGoverned: linked }
    })
  }

  /**
   * Drops a ghost row replaced by a canonical resolution from the read model
   * and cache before re-rendering (#658). The server row, when it existed, is
   * removed by the transaction remove command queued with the resolution.
   */
  function dropServerEntityEffect(
    entityType: 'transaction' | 'pendingMovement',
    id: string,
  ): SyncEffect<void, ClientStorageError> {
    return Effect.gen(function* () {
      if (!readModel) return
      const rows =
        entityType === 'transaction' ? readModel.transactions : readModel.pendingMovements
      if (!rows.some((row) => row.id === id)) return
      const next = applyRemoteChanges(
        readModel,
        [{ entityType, entityId: id, changeType: 'remove', payload: null }],
        readModel.revision,
      )
      readModel = yield* saveReadModel(next)
      setReadModelEtag(null)
      yield* renderReadModel()
    })
  }

  /** Re-renders the State from the current read model and outbox overlay. */
  function renderReadModelEffect(): SyncEffect<void, ClientStorageError> {
    return renderReadModel()
  }

  function adoptIntentResolutionEffect(
    input: AdoptIntentResolutionInput,
  ): SyncEffect<AdoptIntentResolutionResult, ClientStorageError> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return { view: null, published: [] }
      const result = yield* adoptIntentResolutionPrimitive(input)
      yield* refreshIntentState().pipe(Effect.orElseSucceed(() => undefined))
      return result
    })
  }

  /** A discreet notice for an adopted resolution; not an error banner. */
  function notify(message: string): void {
    showToast(message)
  }

  /**
   * Publishes the pending commands of unresolved intents. The link module owns
   * the rules; the store only provides the edge and the lifecycle hook. A
   * failure here never breaks the sync cycle: the intent stays durable and the
   * next startup/reconnection retries it.
   */
  function resumeIntents(
    options: { publishPendingConfirmations?: boolean; downloaded?: boolean } = {},
  ): SyncEffect<void> {
    return Effect.gen(function* () {
      if (!isReady() || isReadOnlyDemoActive()) return
      const [
        { resumeInstrumentLinks },
        { resumePendingConfirmations },
        { resumeRecurringRuleWrites },
      ] = yield* Effect.promise(() =>
        Promise.all([
          import('../lib/client/instrument-link'),
          import('../lib/client/recurring-write'),
          import('../lib/client/recurring-rule-write'),
        ]),
      )
      yield* resumeInstrumentLinks({ downloaded: options.downloaded === true })
      yield* resumePendingConfirmations({
        publish: options.publishPendingConfirmations !== false,
        downloaded: options.downloaded === true,
      })
      yield* resumeRecurringRuleWrites({ downloaded: options.downloaded === true })
    }).pipe(
      Effect.catchCause((cause): Effect.Effect<void> =>
        Cause.hasInterruptsOnly(cause)
          ? (Effect.failCause(cause) as unknown as Effect.Effect<void>)
          : Effect.sync(() => {
              lastError.value = errorMessage(
                Cause.squash(cause),
                'No se pudo reanudar un cambio guardado.',
              )
            }),
      ),
    )
  }

  /**
   * Runs one accepted instrument link's execution in the background (#625
   * review): the store action that owns the runner, so the intention module
   * that accepted the link never executes an Effect itself. The module is
   * imported dynamically, as in `resumeIntents`, to avoid the cycle.
   */
  async function runInstrumentLinkBackground(
    intentId: string,
    ownerId: string,
    instrumentId: string,
    onError: (message: string) => void,
  ): Promise<void> {
    const { executeInstrumentLink } = await import('../lib/client/instrument-link')
    await runEffect(executeInstrumentLink({ intentId, ownerId, instrumentId, onError }))
  }

  /** The outbox as it is now; empty before the client runtime exists. */
  async function listPending(): Promise<OutboxEntry[]> {
    return isReady() ? run(listOutbox()) : []
  }

  /**
   * Closes this page's IndexedDB connections (a real unload does that for us).
   * The integration harness uses it to restart the runtime against the same
   * storage without leaking connections that would block a later logout wipe.
   */
  async function dispose(): Promise<void> {
    stop()
    const leaving = runtime
    runtime = null
    initialized = false
    await leaving?.dispose()
  }

  /**
   * «Restablecer demo» (#606): vacía la cola local del demo y vuelve a
   * proyectar el bootstrap de ejemplo, sin tocar ninguna otra identidad.
   */
  async function resetDemo(): Promise<void> {
    if (!isLocalDemo() || !isReady()) return
    const sample = await demoReadModel()
    await run(clearOutbox())
    pendingCount.value = 0
    intents.value = []
    readModel = sample
    await run(renderReadModel())
  }

  /** Coalesces reconnects, remote notices and local writes into one cycle. */
  async function syncNow(options: { full?: boolean } = {}): Promise<void> {
    // El demo nunca sincroniza con el servidor (#606): su cola es local.
    if (isLocalDemo()) return
    if (!canReachServer() || connection.value === 'offline') return
    if (options.full) readModelStale = true
    if (synchronizing) {
      syncAgainRequested = true
      return synchronizing
    }
    synchronizing = (async () => {
      do {
        syncAgainRequested = false
        syncStatus.value = 'syncing'
        try {
          await run(syncCycle().pipe(Effect.provideService(Unattended, true)))
          // A rejected command leaves a visible error on this cycle; the next
          // successful one clears it instead of this same pass overwriting it.
          if ((syncStatus.value as SyncStatus) === 'error') break
          lastCheckedAt.value = Date.now()
          if (pendingCount.value === 0) {
            syncStatus.value = 'idle'
            lastError.value = null
          }
        } catch (error) {
          lastError.value = errorMessage(error, 'No se pudieron descargar tus cambios.')
          syncStatus.value = 'error'
          if (!readModel) {
            const financialStateStore = useFinancialStateStore(ownPinia)
            shownUnloaded ??= financialStateStore.state
            financialStateStore.failLoad(lastError.value)
          }
          scheduleRetry()
          break
        }
      } while (syncAgainRequested && connection.value === 'online')
    })()
    try {
      await synchronizing
    } finally {
      synchronizing = null
    }
  }

  function syncCycle(): SyncEffect<void, SyncFailure> {
    return Effect.gen(function* () {
      // A bootstrap is the server's state at its own revision: pulling right
      // after it asks for nothing new and only adds round trips to startup.
      // If the flush sends something, the pull after it brings the result
      // back; otherwise the next cycle (focus, reconnection, the 5 s check)
      // catches whatever came since, as it does after any pull.
      const bootstrapped = !readModel || readModelStale
      const postedBefore = postedBatches
      const downloadsBefore = downloads
      // A copy recovered from this device, or older than what was just sent, proves nothing.
      const downloaded = () => downloads > downloadsBefore && postedAtDownload === postedBatches
      // Before sending what was waiting here, the changes tell whether the
      // user has started from scratch or restored a backup since; a bootstrap does not say.
      const waiting = pendingCount.value > 0 || droppedAdvances.length > 0
      if (readModel && (!readModelStale || waiting)) yield* pullUnlocked()
      if (!readModel || readModelStale) {
        // It does not tell whether the server started its versions again.
        if (!waiting) yield* forgetOwnEdits()
        yield* bootstrapUnlocked()
      }
      // Publish whatever is ready before the flush, so a link accepted
      // offline reaches the queue in this same cycle.
      yield* resumeIntents({ downloaded: downloaded() })
      yield* flushEffect()
      if (configurationConfirmed) {
        // The flush confirmed a quote configuration: its absorbed row is the
        // catalog reference the dependent link needs (#491). Render it into
        // the State first (#624: the link now reads the acknowledged
        // tracking link — id and version — from there, not from a cache),
        // then resume right here, before the pull, so an interrupted pull
        // cannot keep the link waiting. Only this confirmation wakes the
        // dependent steps; publishing from the generic hook after any
        // conflict would rebuild a command over a read model that still
        // carries the conflicted queue.
        configurationConfirmed = false
        yield* renderReadModel()
        yield* resumeIntents()
      }
      if ((syncStatus.value as SyncStatus) === 'error') return
      if (!bootstrapped || postedBatches !== postedBefore) yield* pullUnlocked()
      yield* resumeIntents({ downloaded: downloaded() })
      // After the pull: a charge another device made, and maybe deleted, is not made again.
      if (readModel && (advancesDue || chargedOn !== todayISO())) {
        advancesDue = false
        yield* refreshLoadedSubscriptions(readModel)
      }
      if (readModel && rulesRefreshedOn !== todayISO()) yield* refreshLoadedRules()
    })
  }

  function handleConnectionChange(next: ConnectionState): void {
    connection.value = next
    if (next === 'online') void syncNow()
  }

  function installConnectionWatcher(): void {
    stopConnection?.()
    stopConnection = watchSyncConnection({
      changed: () => {
        void syncNow()
      },
      online: () => handleConnectionChange('online'),
      offline: () => handleConnectionChange('offline'),
    })
  }

  /**
   * Shares initialization so the shell cannot race the workspace. It settles
   * once the server has answered (or failed); `onReadable` runs before that,
   * as soon as there is data in the State: this device's own copy, so the page
   * never waits for the network to show what it already has, or on a first
   * visit the server's, before it is stored.
   */
  async function init(
    nextUserId: string,
    options: { email?: string | null; onReadable?: () => void } = {},
  ): Promise<void> {
    if (userId.value === nextUserId && initializing) return initializing
    if (initialized && userId.value === nextUserId && !sessionExpired.value) return
    if (initialized && userId.value === nextUserId) {
      // The session expired and the user signed back in without a reload.
      email.value = options.email ?? email.value
      await resumeSession()
      return
    }
    stop()
    const previousRuntime = runtime
    runtime = null
    // Page-local link targets belong to the leaving session; a different user
    // must never inherit them (#487 review).
    resetLinkTargets()
    unqueuedRows.clear()
    adoptedIds.clear()
    versionNotice = null
    showsQueued = false
    readModel = null
    readModelEtag = null
    shownUnloaded = null
    initialized = false
    sessionExpired.value = false
    userId.value = nextUserId
    email.value = options.email ?? null
    rememberedQuotes = isLocalDemo() ? {} : recallQuotes(nextUserId)
    onReadable = options.onReadable ?? null
    // `initializing` is set before the first await: a second caller (shell and
    // workspace both start it) must wait for this one instead of opening a
    // second runtime whose connections would block the wipe on logout.
    initializing = (async () => {
      await previousRuntime?.dispose()
      try {
        runtime = await createClientRuntime(nextUserId, () => {
          stop()
          closeLocalNotes(nextUserId)
          reloadPage()
        })
      } catch (error) {
        runtime = null
        shownUnloaded = useFinancialStateStore(ownPinia).state
        const message = errorMessage(error, 'No se pudo abrir el almacenamiento local.')
        lastError.value = message
        syncStatus.value = 'error'
        showToast(message)
        throw error
      }
      if (isLocalDemo()) {
        // Segundo adapter (#606): el modelo de lectura es el bootstrap de
        // ejemplo versionado, guardado en la caché del usuario demo para que
        // las referencias se resuelvan igual que en una cuenta real. Los
        // comandos pendientes de la cola se le aplican al renderizar.
        readModel = await run(saveReadModel(await demoReadModel()))
        revision.value = readModel.revision
        pendingCount.value = await run(countDurableWork())
        await run(renderReadModel())
        await run(refreshIntentState().pipe(Effect.orElseSucceed(() => undefined)))
        initialized = true
        return
      }
      const cached = await run(
        Effect.gen(function* () {
          // A cache from another shape version (or with rows that no longer
          // decode) is discarded inside `loadCachedReadModel` — the outbox
          // queue survives — and the full sync below reloads from the server.
          const stored = yield* loadCachedReadModel()
          const cachedRevision = yield* getCachedRevision()
          const pending = yield* countDurableWork()
          return { stored, cachedRevision, pending }
        }),
      )
      readModel = cached.stored?.model ?? null
      readModelEtag = cached.stored?.etag ?? null
      revision.value = readModel?.revision ?? cached.cachedRevision
      pendingCount.value = cached.pending
      await run(renderReadModel())
      await run(refreshIntentState().pipe(Effect.orElseSucceed(() => undefined)))
      if (readModel) {
        startupPending.value = true
        announceReadable()
      }
      // Startup resumes durable work even offline: publishing its commands is
      // local, and a reconnection flush will send them. Pending confirmations
      // only project here; the full sync below (bootstrap/pull) adopts any
      // server-confirmed resolution before publishing their movement (#658).
      await run(resumeIntents({ publishPendingConfirmations: false }))
      installConnectionWatcher()
      rulesRefreshedOn = todayISO()
      const checkedAt = lastCheckedAt.value
      await syncNow({ full: true })
      // The server did not answer: what `app.ts` generates now may lack its rules.
      if (lastCheckedAt.value === checkedAt) rulesRefreshedOn = ''
      initialized = true
    })()
    try {
      await initializing
    } finally {
      initializing = null
      startupPending.value = false
    }
  }

  /**
   * `serverWentBack`: the server answers from an older revision than this device's,
   * as after restoring a backup of its database. Its copy replaces the cached one,
   * which would otherwise win for being newer; the queue of changes is not touched.
   */
  function bootstrapUnlocked({ serverWentBack = false } = {}): SyncEffect<void, SyncFailure> {
    return Effect.gen(function* () {
      const loadingUserId = userId.value
      const loadingRuntime = runtime
      const knownEtag = readModel && !serverWentBack ? readModelEtag : null
      // Nothing sent from here yet: whatever the page asked for early still holds.
      const early =
        postedBatches === 0
          ? yield* Effect.promise(() => takeEarlyBootstrap(loadingUserId, knownEtag))
          : null
      const response =
        early ??
        (yield* sendWithinSilence('/api/bootstrap', {
          headers: { ...identityHeaders(), ...(knownEtag ? { 'If-None-Match': knownEtag } : {}) },
        }))
      if (userId.value !== loadingUserId || runtime !== loadingRuntime) return
      yield* rejectExpiredSession(response)
      if (response.status === 304 && readModel) {
        // Exactly what this device already holds and shows: nothing to decode, store or render.
        readModelStale = false
        noteDownload()
        yield* refreshLoadedSubscriptions(readModel)
        return
      }
      if (!response.ok) {
        return yield* failSync(
          `No se pudieron cargar tus datos (${response.status}). Reintentando…`,
        )
      }
      const payload = yield* readJson(response)
      const bootstrap = yield* Effect.try({
        try: () => parseSyncBootstrap(payload),
        catch: (error) =>
          new SyncError({
            message: error instanceof Error ? error.message : 'El bootstrap recibido no es válido.',
          }),
      })
      const etag = response.headers.get('ETag')
      const firstVisit = !readModel
      if (firstVisit) {
        // Nothing on screen yet: show the data before storing it, which takes longer.
        readModel = bootstrap
        revision.value = bootstrap.revision
        yield* renderReadModel()
        announceReadable()
      }
      if (serverWentBack) {
        yield* discardReadModelCache()
        yield* forgetOwnEdits()
      }
      const stored = yield* saveReadModel(bootstrap, etag)
      readModel = stored
      setReadModelEtag(stored === bootstrap ? etag : null)
      readModelStale = false
      noteDownload()
      revision.value = readModel.revision
      if (!firstVisit || stored !== bootstrap) yield* renderReadModel()
      // The cache was ahead: another tab moved on, or the server went back. The pull tells which.
      if (stored !== bootstrap) yield* pullUnlocked()
      yield* refreshLoadedSubscriptions(bootstrap)
    })
  }

  /**
   * Leaves a dropped advance to be worked out after the pull. Only once per version of the row: if
   * it conflicts again over the same one, it waits for the next startup instead of going round.
   * After a restore it proves no charge: only the rows tell which ones are still there.
   */
  function dropAdvance(
    { command, seen, beforeRestore }: OutboxEntry,
    version: number | undefined,
  ): void {
    if (command.action !== 'update' || !seen) return
    if (beforeRestore) {
      advancesDue = true
      return
    }
    const { entityId: subscriptionId, patch } = command
    advancesDue ||= !droppedAdvances.some(
      (dropped) => dropped.subscriptionId === subscriptionId && dropped.version === version,
    )
    droppedAdvances.push({
      subscriptionId,
      from: seen as unknown as DroppedAdvance['from'],
      until: String((patch as { nextChargeDate?: unknown }).nextChargeDate ?? ''),
      version,
    })
  }

  /** Charges what fell due since the last time, once the server's rows are in. */
  function refreshLoadedSubscriptions(model: SyncBootstrap): SyncEffect<void> {
    return Effect.gen(function* () {
      const day = todayISO()
      if (!model.subscriptions.length) {
        chargedOn = day
        return
      }
      const recoveredSubscriptionIds = model.subscriptions
        .filter((subscription) => !subscription.startDate || !subscription.nextChargeDate)
        .map((subscription) => String(subscription.id))
      const { useMovementsStore } = yield* Effect.promise(() => import('./movements'))
      yield* Effect.promise(() =>
        useMovementsStore(ownPinia).refreshSubscriptions(recoveredSubscriptionIds, droppedAdvances),
      )
      chargedOn = day
    })
  }

  /** Generates the occurrences that fell due since the last time. */
  function refreshLoadedRules(): SyncEffect<void> {
    return Effect.gen(function* () {
      const day = todayISO()
      const { useRecurringStore } = yield* Effect.promise(() => import('./recurring'))
      // Before the pass, which takes it back if an occurrence is not saved.
      rulesRefreshedOn = day
      yield* Effect.promise(() => useRecurringStore(ownPinia).refreshPending())
    })
  }

  /** An occurrence that fell due was not saved: the next cycle generates it again. */
  function refreshRulesAgain(): void {
    rulesRefreshedOn = ''
  }

  /**
   * Surfaces a command that failed to encolar (an invalid payload rejected
   * by `enqueue`/`amendPendingCreate`'s per-entity validation, or any other
   * write failure) the same visible way an already-queued command the
   * server rejects is (`lastError`/`showToast`) — never left to reject a
   * caller's promise. Every domain-store call site fires its intention
   * fire-and-forget, so an unhandled rejection here would reach the user as
   * nothing at all (audit's transversal guardrail, issue #138).
   */
  function surfaceEnqueueError(error: unknown, told = false): void {
    const message =
      error instanceof InvalidCommandError
        ? error.message
        : error instanceof Error
          ? `No se pudo encolar el cambio: ${error.message}`
          : 'No se pudo encolar el cambio.'
    lastError.value = message
    syncStatus.value = 'error'
    if (!told) showToast(message)
  }

  /** A write to this device failed: what runs by itself says so once a day, until one works. */
  function surfaceStorageError(error: ClientStorageError): Effect.Effect<null> {
    return Effect.map(Unattended, (unattended) => {
      const day = todayISO()
      surfaceEnqueueError(error, unattended && storageFailureToldOn === day)
      storageFailureToldOn = day
      return null
    })
  }

  /**
   * The intention-facing enqueue (#625): validates and appends a command,
   * refreshes the pending counter and attempts an immediate flush. It fails
   * with the typed error — `InvalidCommandError`
   * for a payload the shared contract rejects, `ClientStorageError` when
   * the queue cannot be written — and the store action that runs the
   * intention decides how to show it (`runIntention`). Not ready (no
   * runtime, demo fixtures) it succeeds with `null`, as before.
   */
  function enqueueCommandEffect(
    command: OutboxCommandInput,
    context?: EditContext,
  ): SyncEffect<OutboxEntry | null, InvalidCommandError | ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return null
      const canonical = 'entityId' in command ? adoptedIds.get(command.entityId) : undefined
      const entry = yield* enqueue(
        canonical ? ({ ...command, entityId: canonical } as OutboxCommandInput) : command,
        context,
      )
      storageFailureToldOn = ''
      showsQueued = true
      pendingCount.value = yield* countDurableWork().pipe(
        Effect.orElseSucceed(() => pendingCount.value),
      )
      // En el demo el comando queda en su cola local y nunca se envía (#606);
      // el cambio ya se ve porque el store mutó el estado antes de encolar.
      if (entry && !isLocalDemo()) void syncNow()
      return entry
    })
  }

  /**
   * Queues creates and edits together, all or none (`enqueueAll`), then attempts a flush. Not ready
   * it succeeds with `false`: nothing was queued.
   */
  function enqueueAllEffect(
    commands: readonly OutboxCommandInput[],
  ): SyncEffect<boolean, InvalidCommandError | ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return false
      yield* enqueueAll(commands, ({ entityType, data }) => {
        const key = NATURAL_KEYS[entityType]
        const rows = (readModel?.[SYNC_COLLECTIONS[entityType]] ?? []) as unknown as Array<
          Record<string, unknown> & { id: string }
        >
        return key && rows.find((row) => key.every((field) => row[field] === data[field]))?.id
      })
      showsQueued = true
      pendingCount.value = yield* countDurableWork().pipe(
        Effect.orElseSucceed(() => pendingCount.value),
      )
      if (!isLocalDemo()) void syncNow()
      return true
    })
  }

  /** Validates and appends a command to the cola de comandos, then attempts an immediate flush. */
  async function enqueueCommand(command: OutboxCommandInput): Promise<OutboxEntry | null> {
    if (!isReady()) return null
    return runIntention(enqueueCommandEffect(command), null)
  }

  function unresolvedPublications(
    inputs: readonly MovementPublicationInput[],
  ): MovementPublicationResult[] {
    return inputs.map((input) => ({
      movementId: input.movementId,
      outcome: 'unresolved' as const,
      generation: 0,
    }))
  }

  /**
   * Publishes movement commands atomically with their persisted generations
   * (#489). The queue remains the only source of truth: a publication only
   * writes commands, and the immediate flush follows the usual path. A
   * typed failure is surfaced here and read back as `unresolved` for every
   * input — the value movement intentions already branch on — so this
   * effect succeeds with that value instead of failing its caller (#625).
   */
  function publishMovementCommandsEffect(
    inputs: MovementPublicationInput[],
  ): SyncEffect<MovementPublicationResult[]> {
    return Effect.gen(function* () {
      if (!isReady() || inputs.length === 0) return unresolvedPublications(inputs)
      const results = yield* publishMovementCommandsPrimitive(inputs)
      if (results.some((result) => result.outcome === 'published')) storageFailureToldOn = ''
      showsQueued = true
      // It is already queued: whoever saves it does not wait for the recount, only the sending does.
      void run(refreshIntentState())
        .catch(() => undefined)
        .then(() => {
          // En el demo la publicación queda en la cola local, sin envío (#606).
          if (!isLocalDemo() && results.some((result) => result.outcome === 'published'))
            void syncNow()
        })
      return results
    }).pipe(
      Effect.catchTag('InvalidCommandError', (error) =>
        Effect.sync(() => {
          surfaceEnqueueError(error)
          return unresolvedPublications(inputs)
        }),
      ),
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          surfaceEnqueueError(error)
          return unresolvedPublications(inputs)
        }),
      ),
    )
  }

  // -- durable intents (#490) -------------------------------------------------
  // The intention-facing primitives (#625): each returns an Effect and keeps
  // exactly the failure value its promise wrapper used to produce — a typed
  // storage failure is caught by tag, shown in `lastError` (or, for
  // acceptance, as an enqueue error), and read back as null/false/void, so
  // the durable modules branch exactly as before. The promise wrappers stay
  // for the store callers that already speak Promise (shell, tests).

  function acceptIntentEffect(
    input: AcceptDurableIntentInput,
  ): SyncEffect<DurableIntentView | null> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const view = yield* acceptDurableIntentPrimitive(input)
      storageFailureToldOn = ''
      yield* refreshIntentState()
      return view
    }).pipe(Effect.catchTag('ClientStorageError', surfaceStorageError))
  }

  /** Accepts an intent only after its record and fixed targets are durable. */
  async function acceptIntent(input: AcceptDurableIntentInput): Promise<DurableIntentView | null> {
    if (isReadOnlyDemoActive() || !isReady()) return null
    return runIntention(acceptIntentEffect(input), null)
  }

  function listIntentsEffect(): SyncEffect<DurableIntentView[]> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return []
      const views = yield* listDurableIntents()
      intents.value = views
      return views
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          lastError.value = errorMessage(error, 'No se pudieron leer las vinculaciones guardadas.')
          return intents.value
        }),
      ),
    )
  }

  /** The current intent records, refreshed from IndexedDB. */
  async function listIntents(): Promise<DurableIntentView[]> {
    if (isReadOnlyDemoActive() || !isReady()) return []
    return runIntention(listIntentsEffect(), intents.value)
  }

  /**
   * Publishes the commands of named intent steps atomically with their
   * progress. The link module owns which commands and in what order; this is
   * only the store edge that runs the transaction and refreshes the status.
   */
  function publishIntentCommandsEffect(
    id: string,
    commands: IntentCommandInput[],
  ): SyncEffect<PublishIntentCommandsResult | null> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const result = yield* publishIntentCommandsPrimitive(id, commands)
      if (result.published.length > 0) storageFailureToldOn = ''
      yield* refreshIntentState()
      if (result.published.length > 0) void syncNow()
      return result
    }).pipe(
      Effect.catchTag('InvalidCommandError', (error) =>
        Effect.sync(() => {
          surfaceEnqueueError(error)
          return null
        }),
      ),
      Effect.catchTag('ClientStorageError', surfaceStorageError),
    )
  }

  async function publishIntentCommands(
    id: string,
    commands: IntentCommandInput[],
  ): Promise<PublishIntentCommandsResult | null> {
    if (isReadOnlyDemoActive() || !isReady()) return null
    return runIntention(publishIntentCommandsEffect(id, commands), null)
  }

  /** The still-queued command a named intent step owns, if any. */
  function findIntentCommandEffect(
    intentId: string,
    step: string,
  ): SyncEffect<OutboxEntry | null, ClientStorageError> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const entries = yield* listOutbox()
      return (
        entries.find(
          (entry) => entry.intent?.intentId === intentId && entry.intent.step === step,
        ) ?? null
      )
    })
  }

  type QueuedUserInstrumentCommand = {
    seq: number
    commandId: string
    action: 'create' | 'update' | 'remove'
    entityId: string
  }

  /**
   * Queued private quote configuration for an instrument, if the ordinary
   * editor path already wrote one. The link adopts it instead of publishing a
   * duplicate.
   */
  function findQueuedUserInstrumentCommandEffect(
    instrumentId: string,
    trackingId: string | null,
  ): SyncEffect<QueuedUserInstrumentCommand | null> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const entries = yield* listOutbox()
      const match = entries.find((entry) => {
        if (entry.intent) return false
        const command = entry.command
        if (!('entityType' in command) || command.entityType !== 'userInstrument') return false
        if (command.action === 'create') {
          const data = command.data as { id?: unknown; instrumentId?: unknown }
          return data.id === instrumentId || data.instrumentId === instrumentId
        }
        return command.entityId === instrumentId || command.entityId === trackingId
      })
      return match
        ? {
            seq: match.seq,
            commandId: match.command.commandId,
            action: match.command.action as 'create' | 'update' | 'remove',
            entityId:
              match.command.action === 'create'
                ? String((match.command.data as { id?: unknown }).id ?? '')
                : String((match.command as { entityId?: unknown }).entityId ?? ''),
          }
        : null
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          lastError.value = errorMessage(error, 'No se pudo leer la configuración pendiente.')
          return null
        }),
      ),
    )
  }

  async function findQueuedUserInstrumentCommand(
    instrumentId: string,
    trackingId: string | null,
  ): Promise<QueuedUserInstrumentCommand | null> {
    if (isReadOnlyDemoActive() || !isReady()) return null
    return runIntention(findQueuedUserInstrumentCommandEffect(instrumentId, trackingId), null)
  }

  function intentStepEffect(
    step: Effect.Effect<void, ClientStorageError, ClientServices>,
    failureMessage: string,
  ): SyncEffect<void> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return
      yield* step
      yield* refreshIntentState()
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          lastError.value = errorMessage(error, failureMessage)
        }),
      ),
    )
  }

  function completeIntentStepEffect(id: string, step: string): SyncEffect<void> {
    return intentStepEffect(
      completeIntentStepPrimitive(id, step),
      'No se pudo confirmar la vinculación.',
    )
  }

  /** The read model already proves a dependency effect; do not resend it. */
  async function completeIntentStep(id: string, step: string): Promise<void> {
    if (isReadOnlyDemoActive() || !isReady()) return
    await runIntention(completeIntentStepEffect(id, step), undefined)
  }

  function reopenIntentStepEffect(id: string, step: string): SyncEffect<void> {
    return intentStepEffect(
      reopenIntentStepPrimitive(id, step),
      'No se pudo retomar la vinculación.',
    )
  }

  function markIntentWaitingEffect(id: string, reason: IntentWaitReason): SyncEffect<void> {
    return intentStepEffect(
      markIntentWaitingPrimitive(id, reason),
      'No se pudo guardar el estado de la vinculación.',
    )
  }

  function failIntentEffect(id: string, message: string): SyncEffect<void> {
    return intentStepEffect(
      failDurableIntentPrimitive(id, message),
      'No se pudo guardar el fallo de la vinculación.',
    )
  }

  async function failIntent(id: string, message: string): Promise<void> {
    if (isReadOnlyDemoActive() || !isReady()) return
    await runIntention(failIntentEffect(id, message), undefined)
  }

  function cancelIntentStepEffect(id: string, step: string): SyncEffect<void> {
    return intentStepEffect(
      cancelIntentStepPrimitive(id, step),
      'No se pudo cancelar el objetivo de la vinculación.',
    )
  }

  function retryIntentEffect(id: string): SyncEffect<DurableIntentView | null> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const view = yield* retryDurableIntent(id)
      yield* refreshIntentState()
      return view
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          lastError.value = errorMessage(error, 'No se pudo reintentar la vinculación.')
          return null
        }),
      ),
    )
  }

  /** Explicit retry: same movement identity, a new command attempt. */
  async function retryIntent(id: string): Promise<DurableIntentView | null> {
    if (isReadOnlyDemoActive() || !isReady()) return null
    const view = await runIntention(retryIntentEffect(id), null)
    if (view) {
      await run(resumeIntents())
      if (pendingCount.value > 0) void syncNow()
    }
    return view
  }

  function discardIntentEffect(id: string): SyncEffect<DiscardIntentResult | null> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const result = yield* discardDurableIntent(id)
      yield* refreshIntentState()
      if (result && !result.finalized) void syncNow()
      return result
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          lastError.value = errorMessage(error, 'No se pudo descartar la vinculación.')
          return null
        }),
      ),
    )
  }

  /**
   * Forgets an intent that can never be saved, because the server no longer has what it depends on
   * (a restored backup took it away), and says what was `lost`. False while a request may be on its way.
   */
  function abandonIntentEffect(
    id: string,
    lost: readonly UnsavedChange[],
  ): SyncEffect<boolean, ClientStorageError> {
    return Effect.gen(function* () {
      const discarded = yield* discardIntentEffect(id)
      if (!discarded?.finalized) return false
      unsavedChanges.value = addUnsaved(unsavedChanges.value, lost)
      yield* deleteIntentEffect(id)
      yield* renderReadModel()
      return true
    })
  }

  /**
   * Cancels what is still cancellable. An already-claimed request is
   * reconciled by the normal flush before the discard is reported as final.
   */
  async function discardIntent(id: string) {
    if (isReadOnlyDemoActive() || !isReady()) return null
    return runIntention(discardIntentEffect(id), null)
  }

  /** Publishes pending intent commands now, even offline (they are queue-local). */
  async function resumePendingIntents(): Promise<void> {
    if (isReadOnlyDemoActive() || !isReady()) return
    await run(resumeIntents())
    await run(refreshIntentState().pipe(Effect.orElseSucceed(() => undefined)))
  }

  function acceptPendingConfirmationEffect(
    input: AcceptDurableIntentInput & { id: string },
  ): SyncEffect<DurableIntentView | null> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return null
      const { view } = yield* acceptOrReadDurableIntent(input)
      yield* refreshIntentState()
      return view
    }).pipe(Effect.catchTag('ClientStorageError', surfaceStorageError))
  }

  function deleteIntentEffect(id: string): SyncEffect<boolean> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady()) return false
      const deleted = yield* deleteDurableIntent(id)
      if (deleted) yield* refreshIntentState()
      return deleted
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          lastError.value = errorMessage(error, 'No se pudo retirar una intención confirmada.')
          return false
        }),
      ),
    )
  }

  function readMovementPublicationsEffect(
    movementIds: readonly string[],
  ): SyncEffect<Map<string, MovementPublicationRecord>, ClientStorageError> {
    return Effect.gen(function* () {
      if (isReadOnlyDemoActive() || !isReady() || movementIds.length === 0) return new Map()
      return yield* readMovementPublicationsPrimitive(movementIds)
    })
  }

  /** Reads the persisted publication generations of some movements. */
  async function readMovementPublications(
    movementIds: string[],
  ): Promise<Map<string, MovementPublicationRecord>> {
    if (isReadOnlyDemoActive() || !isReady() || movementIds.length === 0) return new Map()
    return run(readMovementPublicationsEffect(movementIds))
  }

  function scheduleRetry(): void {
    if (retryTimer) {
      return
    }
    const delay = Math.min(RETRY_BASE_DELAY_MS * 2 ** retryAttempt, RETRY_MAX_DELAY_MS)
    retryAttempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      void syncNow()
    }, delay)
  }

  /** Applies one command's returned entity back into the local cache. */
  function confirmedChange(command: OutboxEntry['command'], entity: unknown): RemoteChange | null {
    if (command.action === 'settingsUpdate') {
      return entity && typeof entity === 'object'
        ? {
            entityType: 'userSettings',
            entityId: '',
            changeType: 'update',
            payload: JSON.stringify(entity),
          }
        : null
    }
    if (command.action === 'remove') {
      return {
        entityType: command.entityType,
        entityId: command.entityId,
        changeType: 'remove',
        payload: null,
      }
    }
    if (
      (command.action === 'create' || command.action === 'update') &&
      entity &&
      typeof entity === 'object'
    ) {
      const id = (entity as { id?: unknown }).id
      if (typeof id !== 'string') return null
      return {
        entityType: command.entityType,
        entityId: id,
        changeType: 'update',
        // A tracking link's row says which instrument, not what it is: until the catalog
        // comes, it keeps what the command said, so the instrument is never nameless.
        payload: JSON.stringify(
          command.entityType === 'userInstrument'
            ? { ...(command.action === 'create' ? command.data : command.patch), ...entity }
            : entity,
        ),
      }
    }
    return null
  }

  /**
   * Writes the server's confirmed rows into the cache. Returns `false` when
   * the cache could not take them: an intent's command then stays queued
   * (the replay is idempotent) instead of retiring a confirmation the local
   * projection never received.
   */
  function absorbConfirmed(changes: RemoteChange[]): SyncEffect<boolean> {
    return Effect.gen(function* () {
      if (changes.length === 0) return true
      if (!readModel) return true
      readModel = yield* saveReadModel(applyRemoteChanges(readModel, changes, readModel.revision))
      setReadModelEtag(null)
      return true
    }).pipe(
      Effect.catchTag('ClientStorageError', (error) =>
        Effect.sync(() => {
          // The next pull brings the same rows; until then a full read is the safe fallback.
          console.warn('[sync] No se pudo incorporar un cambio confirmado', error)
          readModelStale = true
          return false
        }),
      ),
    )
  }

  /**
   * Pops up to 5 outbox entries and POSTs them to `/api/sync` (the server's
   * batch cap).
   *
   * Fix: a caller that arrives while a flush is already in-flight
   * (`flushing` true — every mutation's `enqueueCommand` fires its own
   * `void flush()`, so this is the common case, not an edge case) used to
   * just no-op and be forgotten, with no `flushAgainRequested`-style
   * follow-up. The *one* place that tried to compensate was this
   * function's own tail continuation (`if (... || countOutbox > 0) { void
   * flush() }`) — but that ran *before* the `finally` block below reset
   * `flushing`, so that recursive call always hit the same `flushing`
   * guard and no-opped too. Net effect: an entity enqueued while another
   * command's flush was in flight (e.g. a `create` built while a sibling
   * `create` — its own required-FK dependency, resolved moments earlier in
   * the same build chain — was still round-tripping) could sit in the
   * outbox indefinitely, picked up only by some unrelated later trigger
   * (another mutation, a reconnect) rather than promptly. Now: a `flush()`
   * call that arrives mid-flight sets a flag instead of silently
   * vanishing, and the `finally` block (after `flushing` is actually back
   * to `false`) honors it with one more real attempt.
   */
  async function flush(): Promise<void> {
    // El demo nunca envía su cola al servidor (#606).
    if (isLocalDemo() || !canReachServer()) return
    await run(flushEffect())
  }

  function flushEffect(): SyncEffect<void, SyncFailure> {
    return Effect.gen(function* () {
      if (!canReachServer()) return
      if (flushing) {
        flushAgainRequested = true
        return
      }
      if (connection.value === 'offline') return
      flushing = true
      yield* withSyncLock(userId.value!, sendBatch()).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            flushing = false
          }),
        ),
        Effect.andThen(
          Effect.suspend(() => {
            if (!flushAgainRequested) return Effect.void
            flushAgainRequested = false
            return flushEffect()
          }),
        ),
        // Once nothing else goes out, or it failed: all the batches are told at once.
        Effect.ensuring(Effect.sync(sayVersionNotice)),
      )
    })
  }

  /**
   * Cuts the batch before a change to a charge, budget cell or snapshot created in it: the server
   * may answer that create with the row another device stored, and the change must go to that one.
   * Also before a second change to the same row, which goes on top of the first
   * (`appliedEdits`), and before a second one to the settings, compared with what the first left.
   */
  function beforeDependentChange(entries: OutboxEntry[]): OutboxEntry[] {
    const created = new Set<unknown>()
    const edited = new Set<string>()
    const cut = entries.findIndex((entry) => {
      const { command } = entry
      if (
        command.action === 'create' &&
        (isSubscriptionCharge(entry) || NATURAL_KEYS[command.entityType])
      ) {
        created.add(command.data.id)
      }
      if (command.action === 'settingsUpdate') {
        if (edited.has('settings')) return true
        edited.add('settings')
      }
      if (!('entityId' in command)) return false
      const edit = JSON.stringify([command.entityType, command.entityId])
      if (created.has(command.entityId) || (edited.has(edit) && isRebasable(entry))) return true
      edited.add(edit)
      return false
    })
    return cut < 0 ? entries : entries.slice(0, cut)
  }

  /**
   * Whether the screen already shows what the server just confirmed for a whole batch: movements
   * applied right on top of the version shown. Its rows then only need their new version, the one
   * the next edit is based on; any other outcome may carry something this device has not shown.
   */
  function confirmShownMovements(batch: OutboxEntry[], results: SyncCommandResult[]): boolean {
    const shown = new Map(
      useFinancialStateStore(ownPinia).transactions.map((row) => [row.id, row] as const),
    )
    const confirmed: Array<[row: Transaction, entity: { version: number; createdAt?: string }]> = []
    for (const [index, { command }] of batch.entries()) {
      const result = results[index]
      if (result?.status !== 'applied') return false
      if (!('entityType' in command) || command.entityType !== 'transaction') return false
      if (command.action === 'remove') continue
      const entity = result.entity as
        { id: string; version: number; createdAt?: string } | undefined
      const row = entity && shown.get(entity.id)
      if (!row || entity.version !== (row.version ?? 0) + 1) return false
      confirmed.push([row, entity])
    }
    // `createdAt` places it in its day.
    for (const [row, { version, createdAt }] of confirmed)
      Object.assign(row, { version, createdAt })
    return true
  }

  /** Whether this change, or one made here after it, skips, confirms or removes its pending. */
  function closesPending({ seq, command }: OutboxEntry): SyncEffect<boolean, ClientStorageError> {
    return Effect.gen(function* () {
      if (command.action !== 'update') return false
      const { entityId, patch } = command
      const closed = (yield* listOutbox()).some(
        ({ seq: later, command: next }) =>
          later >= seq &&
          ((next.action === 'update' &&
            next.entityId === entityId &&
            ['skipped', 'cancelled'].includes(String(next.patch.status))) ||
            (next.action === 'remove' && next.entityId === patch.recurringRuleId)),
      )
      if (closed) return true
      return (yield* listDurableIntents()).some(
        ({ intent, steps }) =>
          intent.kind === 'pendingConfirmation' &&
          intent.targetIds.includes(entityId) &&
          steps.some(
            ({ step, state }) => step === 'movement' && !['failed', 'cancelled'].includes(state),
          ),
      )
    })
  }

  /** Sends the outbox head; runs under the sync lock so no other client resends it. */
  function sendBatch(): SyncEffect<void, SyncFailure> {
    return Effect.gen(function* () {
      const sendingUserId = userId.value
      const sendingRuntime = runtime
      // Once the head has failed, send it alone so a failure is charged to
      // the entry that caused it, not to whichever command led the batch.
      const [head] = yield* peekBatch(1)
      const peeked = beforeDependentChange(head && head.attempts > 0 ? [head] : yield* peekBatch(5))
      if (peeked.length === 0) {
        // Another tab sent what this one was waiting for.
        if (pendingCount.value > 0) yield* refreshIntentState()
        return
      }
      if (userId.value !== sendingUserId || runtime !== sendingRuntime) return

      // Transactional claim: two tabs (also without Web Locks) cannot both
      // mark and send one intent step. It returns the entries as claimed, with
      // any edit that landed after the read above; only those are sent.
      const batch = yield* claimIntentCommands(
        peeked.map((entry) => entry.seq),
        movementPublicationWriterId(),
      )
      if (batch.length === 0) return
      const intentSeqs = batch.filter((entry) => entry.intent).map((entry) => entry.seq)
      const releaseClaims = () =>
        releaseIntentClaims(intentSeqs).pipe(Effect.orElseSucceed(() => undefined))

      syncStatus.value = 'syncing'
      postedBatches += 1
      const outcome = yield* sendWithinSilence('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Finance-User-Id': sendingUserId! },
        body: JSON.stringify({ commands: batch.map((entry) => entry.command) }),
      }).pipe(
        Effect.map((response) => ({ ok: true as const, response })),
        Effect.catchTag('ClientNetworkError', () =>
          Effect.succeed({ ok: false as const, message: 'Error de red' }),
        ),
      )
      if (!outcome.ok) {
        yield* releaseClaims()
        return yield* handleSendFailure(batch, outcome.message)
      }
      const response = outcome.response
      if (userId.value !== sendingUserId || runtime !== sendingRuntime) return
      yield* rejectExpiredSession(response)

      if (!response.ok && response.status !== 409) {
        yield* releaseClaims()
        return yield* handleSendFailure(batch, `El servidor respondió ${response.status}`, true)
      }

      const body = (yield* readJson(response).pipe(
        Effect.orElseSucceed(
          () => null as { results: SyncCommandResult[]; revision: number; halted: boolean } | null,
        ),
      )) as { results: SyncCommandResult[]; revision: number; halted: boolean } | null
      if (!body) {
        yield* releaseClaims()
        return yield* handleSendFailure(batch, 'La respuesta de sincronización no es válida.')
      }
      const plainAcked: number[] = []
      /** Per-step outcomes committed atomically with the intent progress. */
      const intentOutcomes: IntentCommandOutcome[] = []
      /** Canonical resolutions returned for commands without an intent (#658). */
      const plainResolutions: PlainCommandResolution[] = []
      /** Optimistic Movements replaced by a canonical server resolution (#658). */
      const retireTransactions: RetireTransactionInput[] = []
      /** Created rows the server already held under another id. */
      const replacedRows = new Map<string, ReplacedRow>()
      const appliedEdits: AppliedEdit[] = []
      // ADR 0003: a same-user conflict is never worth a modal — it is
      // reapplied over the server's current version and the queue keeps
      // moving, instead of parking the command and freezing everything
      // behind it (audit §2.4).
      const retries: RebaseTarget[] = []
      // A link-owned command from a build without intents (#489 queue) is not
      // blindly rebased: the old recovery path re-reads the movement.
      const linkConflicts: Array<{
        movementId: string
        instrumentId: string
      }> = []
      let lastDropMessage: string | null = null
      const refused: UnsavedChange[] = []
      // Another request still holds this command's reservation; the server
      // halted the batch there, so the entry stays queued and is resent
      // after a backoff instead of immediately.
      let resendAfterBackoff = false
      const confirmed: Array<RemoteChange | null> = []
      let processed = 0
      for (const [index, result] of body.results.entries()) {
        const entry = batch[index]
        if (!entry) {
          continue
        }
        processed = index + 1
        if (result.status === 'in_progress') {
          if (entry.intent) {
            intentOutcomes.push({
              entry,
              status: 'uncertain',
              message: result.message,
            })
          }
          resendAfterBackoff = true
          break
        }
        const resolution = adoptableResolution(entry.command, result)
        const resolvedConflict =
          result.status === 'conflict' && resolution !== undefined && resolution.transactionId
        if (result.status === 'applied' || result.status === 'noop' || resolvedConflict) {
          const command = entry.command
          // Applied before a restore: the row just downloaded, or its absence, is what counts.
          const outdated = entry.beforeRestore && result.replayed
          if (entry.reapplied) noteVersion(entry.reapplied)
          if (result.status === 'applied') {
            const tracksInstrument =
              'entityType' in command && command.entityType === 'userInstrument'
            // The link to an instrument waits for its row, even if the restore took it away.
            if (!outdated || tracksInstrument)
              confirmed.push(confirmedChange(command, result.entity))
            if (tracksInstrument) configurationConfirmed = true
            if (command.action === 'update' && result.entity) {
              appliedEdits.push({
                entityType: command.entityType,
                entityId: command.entityId,
                baseVersion: command.baseVersion,
                version: (result.entity as { version: number }).version,
              })
            }
            if (
              command.action === 'settingsUpdate' &&
              command.baseVersion !== undefined &&
              result.entity
            ) {
              appliedEdits.push({
                ...SETTINGS_ROW,
                baseVersion: command.baseVersion,
                version: (result.entity as { version: number }).version,
              })
            }
          } else if (result.entity !== undefined) {
            // A noop with an explicit canonical entity (duplicate occurrence,
            // already fulfilled externally) still converges the read model and
            // cache to that row (#658).
            confirmed.push(confirmedChange(command, result.entity))
          }
          if (!outdated && result.entity !== undefined && command.action === 'settingsUpdate') {
            // Keeps this device's `user_settings.version` current, so the next
            // settings command sends the right `baseVersion` (audit §6.4).
            // `pullChanges` deliberately skips `userSettings` (it has no
            // object store), so nothing else refreshes it.
            yield* setCachedSettings(result.entity)
          }
          if (
            result.status === 'noop' &&
            'entityType' in command &&
            command.entityType === 'userInstrument'
          ) {
            // The configuration already existed server-side; the local read
            // model may never have seen it. Force a fresh bootstrap so the
            // dependent link resolves its catalog reference (#491).
            readModelStale = true
          }
          if (
            command.action === 'create' &&
            (command.entityType === 'transaction' || NATURAL_KEYS[command.entityType]) &&
            result.entityId &&
            result.entityId !== command.data.id
          ) {
            // Another device had put its own there first: ours replaced it, and it is said.
            if (result.status === 'applied') {
              noteVersion(
                keepsOthersBalances(command.data, result.entity) ? 'combined' : 'replaced',
              )
            }
            adoptedIds.set(String(command.data.id), result.entityId)
            replacedRows.set(String(command.data.id), {
              entityType: command.entityType,
              entityId: result.entityId,
              ...(result.status === 'applied'
                ? { version: (result.entity as { version: number }).version }
                : {}),
            })
          }
          if (resolution) {
            // A canonical occurrence/Movement replaces the optimistic ids:
            // hide any landed ghost Movement locally and queue its removal
            // (durable-intents does the atomic remap of the queue).
            const oldOccurrence = commandOldOccurrenceId(command)
            if (
              oldOccurrence &&
              oldOccurrence !== resolution.occurrenceId &&
              readModel?.pendingMovements.some((row) => row.id === oldOccurrence)
            ) {
              confirmed.push({
                entityType: 'pendingMovement',
                entityId: oldOccurrence,
                changeType: 'remove',
                payload: null,
              })
            }
            const oldTransaction = commandOldTransactionId(command)
            if (
              oldTransaction &&
              resolution.transactionId &&
              oldTransaction !== resolution.transactionId
            ) {
              const ghost = readModel?.transactions.find((row) => row.id === oldTransaction)
              if (ghost) {
                retireTransactions.push({
                  id: oldTransaction,
                  baseVersion: ghost.version ?? 1,
                })
                confirmed.push({
                  entityType: 'transaction',
                  entityId: oldTransaction,
                  changeType: 'remove',
                  payload: null,
                })
              }
            }
          }
          if (entry.intent) {
            intentOutcomes.push({
              entry,
              status: 'confirmed',
              ...(resolution ? { resolution } : {}),
            })
          } else {
            plainAcked.push(entry.seq)
            if (resolution) plainResolutions.push({ entry, resolution })
          }
        } else if (result.status === 'conflict') {
          const command = entry.command
          if (entry.intent) {
            // The owning module rebuilds this step from the movement's current
            // state after this cycle pulled the server's rows. Never rebase
            // the stored patch (#489/#487).
            const step = `${entry.intent.intentId}:${entry.intent.step}`
            const baseVersion = 'baseVersion' in command ? (command.baseVersion ?? 0) : 0
            const last = refusedVersions.get(step)
            const times = last?.baseVersion === baseVersion ? last.times + 1 : 1
            refusedVersions.set(step, { baseVersion, times })
            // A step rebuilt before the download that brings the new version is refused again, but
            // one that never moves on would be sent forever: it fails, and the user can retry it.
            const stalled = times >= MAX_REFUSALS_PER_VERSION
            if (stalled) refusedVersions.delete(step)
            intentOutcomes.push({
              entry,
              status: stalled ? 'failed' : 'pending',
              message: result.message,
            })
            if (stalled) lastDropMessage = result.message ?? 'No se pudo aplicar un cambio.'
          } else if (
            entry.publication?.origin === 'instrumentLink' &&
            command.action === 'update'
          ) {
            plainAcked.push(entry.seq)
            linkConflicts.push({
              movementId: entry.publication.movementId,
              instrumentId: entry.publication.instrumentId,
            })
          } else if (entry.automatic) {
            plainAcked.push(entry.seq)
            dropAdvance(entry, result.currentVersion)
          } else if (command.action === 'update' || command.action === 'remove') {
            const combined =
              entry.reapplied !== 'replaced' &&
              entry.seen !== undefined &&
              stillHolds(command.entityType, result.entity, entry.seen)
            retries.push({
              seq: entry.seq,
              baseVersion: result.currentVersion ?? command.baseVersion,
              reapplied: combined ? 'combined' : 'replaced',
            })
          } else if (command.action === 'settingsUpdate') {
            // ADR 0003 for the settings singleton: rebase over the server's
            // version instead of leaving the entry queued, where a stale
            // `baseVersion` would conflict forever.
            // This device's own earlier change is no conflict (`appliedEdits`). The answer does
            // not bring the settings: they are the read model's, pulled before sending.
            const combined =
              entry.reapplied !== 'replaced' &&
              entry.seen !== undefined &&
              readModel !== null &&
              readModel.settings?.version === result.currentVersion &&
              settingsStillHold(readModel, entry.seen)
            retries.push({
              seq: entry.seq,
              baseVersion: result.currentVersion ?? command.baseVersion,
              reapplied: combined ? 'combined' : 'replaced',
            })
          }
        } else {
          // `not_found` (entity removed elsewhere) and `rejected` (invalid
          // payload, dangling reference, entity in use) can never succeed on
          // retry, so acknowledge them out of the outbox — surfaced via
          // `lastError` (and, for an intent, as a persisted failure) rather
          // than silently dropped.
          //
          // A pending movement's rule can be removed elsewhere (another tab or
          // device): the server deletes its open unfulfilled occurrences (#656),
          // so the queued update has nothing left to address. An intent records
          // its own failure (#493); an edit is lost, and it is said, unless the
          // pending was closed by it or by something done here afterwards.
          const removedDependency =
            result.status === 'not_found' &&
            'entityType' in entry.command &&
            entry.command.entityType === 'pendingMovement' &&
            (entry.intent !== undefined || (yield* closesPending(entry)))
          // Removing what another device already removed loses nothing either.
          const alreadyRemoved = result.status === 'not_found' && entry.command.action === 'remove'
          // Nor does an occurrence the app generated and nobody edited, or one skipped before it was sent.
          const nothingWritten =
            entry.automatic ||
            (entry.command.action === 'create' &&
              entry.command.entityType === 'pendingMovement' &&
              entry.command.data.status === 'skipped')
          if (entry.intent) {
            intentOutcomes.push({
              entry,
              status: 'failed',
              message: result.message,
            })
          } else {
            plainAcked.push(entry.seq)
          }
          if (!removedDependency && !alreadyRemoved && !nothingWritten) {
            lastDropMessage = result.message ?? `No se pudo aplicar un cambio (${result.status}).`
            refused.push(
              unsavedChange(
                entry.command,
                useFinancialStateStore(ownPinia).state,
                removedNames,
                result.message,
              ),
            )
          }
        }
      }

      // Entries the server never processed (a halted batch) keep their
      // command and become resendable immediately instead of waiting a lease.
      if (processed < batch.length) {
        yield* releaseIntentClaims(
          batch
            .slice(processed)
            .filter((entry) => entry.intent)
            .map((entry) => entry.seq),
        ).pipe(Effect.orElseSucceed(() => undefined))
      }

      // The read model takes the confirmed results before the outbox lets
      // them go, so no reload (even offline) can see neither of the two.
      const absorbed = yield* absorbConfirmed(confirmed.filter((change) => change !== null))
      if (!absorbed) {
        // Keep the intent's command: the replay is idempotent and the next
        // attempt can absorb the same confirmation.
        for (const result of intentOutcomes) {
          if (result.status === 'confirmed') result.status = 'uncertain'
        }
      }
      yield* rebaseOutbox(retries)
      yield* commitIntentCommands({
        plainSeqs: plainAcked,
        outcomes: intentOutcomes,
        ...(plainResolutions.length > 0 ? { plainResolutions } : {}),
        ...(retireTransactions.length > 0 ? { retireTransactions } : {}),
        ...(replacedRows.size > 0 ? { replacedRows } : {}),
        appliedEdits,
      })
      // A long queue rebuilds the State once, with its last batch.
      const moreToSend = (yield* peekBatch(1)).length > 0
      if (moreToSend && confirmShownMovements(batch, body.results)) showsQueued = true
      else if (readModel) yield* renderReadModel()
      yield* refreshIntentState().pipe(Effect.orElseSucceed(() => undefined))
      // The cursor deliberately does NOT move here (audit §5.3). `body.revision`
      // is the user's *global* revision after this batch, which includes changes
      // other devices made and this one has never applied — adopting it would
      // put them below the cursor and they would never be pulled again. Only
      // `pullChanges`, which actually applies changes, may advance it.

      lastError.value = lastDropMessage
      syncStatus.value = lastDropMessage ? 'error' : 'idle'

      if (linkConflicts.length > 0) {
        // Fire-and-forget on purpose: the recovery must wait for this sync
        // cycle (and its lock) to finish before pulling and republishing.
        void recoverLinkCommands(linkConflicts)
      }
      if (intentOutcomes.some((result) => result.status === 'pending')) {
        // The next cycle pulls the server's current rows and the intent owner
        // republishes from them with a fresh command identity.
        syncAgainRequested = true
      }
      if (refused.length > 0) unsavedChanges.value = addUnsaved(unsavedChanges.value, refused)

      if (resendAfterBackoff) {
        scheduleRetry()
      } else {
        retryAttempt = 0
        if (body.halted || (yield* countDurableWork()) > 0) {
          flushAgainRequested = true
        }
      }
    })
  }

  /**
   * A failed send keeps the edit: the head entry records the attempt and the
   * store retries with backoff. Shared by the transport and HTTP-status paths.
   */
  function handleSendFailure(
    batch: OutboxEntry[],
    message: string,
    reachedServer = false,
  ): SyncEffect<void> {
    return Effect.gen(function* () {
      syncStatus.value = 'error'
      lastError.value = message
      // A transient server failure cannot invalidate an accepted local edit.
      if (reachedServer) {
        yield* recordFailure(batch[0].seq, message).pipe(Effect.orElseSucceed(() => undefined))
      }
      scheduleRetry()
    })
  }

  /** Runs before the rows leave the screen. */
  function rememberRemoved(changes: readonly RemoteChange[]): void {
    const { state } = useFinancialStateStore(ownPinia)
    for (const { entityType, entityId, changeType } of changes) {
      const name = changeType === 'remove' && rowName(entityType, entityId, state)
      if (name) removedNames.set(rowKey(entityType, entityId), name)
    }
  }

  /** Persists rows, projection and cursor in one IndexedDB transaction. */
  function pullChanges(): Promise<void> {
    return userId.value ? run(withSyncLock(userId.value, pullUnlocked())) : Promise.resolve()
  }

  /**
   * «Empezar de cero», here or on another device: what was waiting to be sent
   * before it belongs to the deleted data and would bring part of it back. What
   * came later stays, and so does whatever this device's clock cannot tell apart:
   * losing a change is worse than bringing back an old one.
   */
  function forgetWipedData(
    wipedAt: string,
    serverTime: string | undefined,
  ): SyncEffect<void, ClientStorageError> {
    return Effect.gen(function* () {
      rememberedQuotes = {}
      if (userId.value) forgetMarket(userId.value)
      const clockError = Math.abs(Date.parse(serverTime ?? '') - Date.now())
      const discarded = yield* discardWorkBefore(Date.parse(wipedAt) - clockError)
      yield* refreshIntentState()
      if (discarded) showToast('Se han descartado cambios anteriores a empezar de cero.')
    })
  }

  function pullUnlocked(): SyncEffect<void, SyncFailure> {
    return Effect.gen(function* () {
      if (!canReachServer() || !readModel) return
      let hasMore: boolean
      do {
        const response = yield* sendWithinSilence(`/api/changes?since=${revision.value}`, {
          headers: identityHeaders(),
        })
        yield* rejectExpiredSession(response)
        if (!response.ok) {
          return yield* failSync(`No se pudieron descargar tus cambios (${response.status}).`)
        }
        const body = (yield* readJson(response)) as {
          revision: number
          changes: RemoteChange[]
          hasMore?: boolean
          requiresBootstrap?: boolean
          serverTime?: string
        }
        // After a restore the queue stays, even if the user started from scratch before it.
        const lastReset = body.changes.findLast((change) => change.entityType === 'reset')
        if (lastReset) {
          droppedAdvances = []
          yield* markBeforeRestore()
          yield* forgetOwnEdits()
        }
        if (lastReset?.changeType === 'remove') {
          yield* forgetWipedData(lastReset.createdAt ?? '', body.serverTime)
        }
        if (
          body.requiresBootstrap ||
          body.changes.some(
            (change) => change.entityType === 'userInstrument' || change.entityType === 'reset',
          )
        ) {
          yield* bootstrapUnlocked()
          return
        }
        if (!Number.isSafeInteger(body.revision)) {
          return yield* failSync('La revisión remota no es válida.')
        }
        if (body.revision < revision.value) {
          yield* bootstrapUnlocked({ serverWentBack: true })
          return
        }
        if (body.changes.length || body.revision !== revision.value) {
          const previous: SyncBootstrap = readModel
          const next = applyRemoteChanges(previous, body.changes, body.revision)
          rememberRemoved(body.changes)
          // This device's own changes come back too: with nothing new, only the cursor moves.
          readModel = yield* holdsSameRows(previous, next)
            ? advanceReadModel(previous, body.revision)
            : saveReadModel(next)
          setReadModelEtag(null)
          revision.value = readModel.revision
          if (!holdsSameRows(previous, readModel)) yield* renderReadModel()
        }
        hasMore = body.hasMore === true
      } while (hasMore)
      noteDownload()
      // Another tab emptied the queue; what the server rejected there comes in no change.
      if (showsQueued && (yield* peekBatch(1)).length === 0) yield* renderReadModel()
    })
  }

  /**
   * The `user_settings.version` this device last saw (audit §6.4).
   * `syncSettingsUpdate` sends it as the command's `baseVersion`, so a
   * settings write from a device that is behind becomes a conflict the queue
   * rebases, instead of silently overwriting another device's currency or
   * theme. `null` before this device has ever seen the row, which the server
   * reads as "create it".
   */
  function getSettingsVersionEffect(): SyncEffect<number | null, ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return null
      const settings = yield* getCachedSettings<{ version?: unknown } | null>()
      const version = settings?.version
      return typeof version === 'number' ? version : null
    })
  }

  /** What the settings in `patch` held here, with what is still queued (`OutboxEntry.seen`). */
  function seenSettingsEffect(
    patch: Record<string, unknown>,
  ): SyncEffect<Record<string, unknown> | undefined, ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady() || !readModel) return undefined
      const queued = (yield* listOutbox()).map(({ command }) => command)
      const settings = queued.filter(({ action }) => action === 'settingsUpdate')
      return heldSettings(applyPendingCommands(readModel, settings), patch)
    })
  }

  /** The still-queued `create` entry for an entity, without writing anything. */
  function peekPendingCreateEffect(
    entityType: SyncEntityType,
    matches: PendingCreateMatch,
  ): SyncEffect<OutboxEntry | null, ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return null
      return (yield* findPendingCreate(entityType, matches)) ?? null
    })
  }

  /**
   * Reads the client-minted id (ADR 0001) off a still-queued, not-yet-
   * acknowledged `create` command matching `matches`, without amending or
   * removing it. Used by callers that need to *reference* the entity (as a
   * foreign key on another command in the same batch) before its own create
   * has been acknowledged — e.g. a budget entry pointing at a category
   * that hasn't synced yet. `null` if nothing is pending or the pending
   * create wasn't minted with an id.
   */
  function peekPendingCreateIdEffect(
    entityType: SyncEntityType,
    matches: PendingCreateMatch,
  ): SyncEffect<string | null, ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return null
      const pending = yield* findPendingCreate(entityType, matches)
      if (!pending || pending.command.action !== 'create') return null
      const id = (pending.command.data as { id?: unknown }).id
      return typeof id === 'string' ? id : null
    })
  }

  /**
   * The id of a row whose `create` has left this client: on its way, or confirmed while the `State`
   * has not shown its version yet. A change to it needs its own command; `null` means the `create`
   * is still here to amend, or there is none.
   */
  function sentCreateIdEffect(
    entityType: SyncEntityType,
    matches: PendingCreateMatch,
  ): SyncEffect<string | null, ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return null
      const pending = yield* findPendingCreate(entityType, matches)
      if (pending) {
        if (!mayHaveLeft(pending) || pending.command.action !== 'create') return null
        const id = (pending.command.data as { id?: unknown }).id
        return typeof id === 'string' ? id : null
      }
      const rows = (readModel?.[SYNC_COLLECTIONS[entityType]] ?? []) as unknown as Array<
        Record<string, unknown> & { id: string }
      >
      return rows.find(matches)?.id ?? null
    })
  }

  /**
   * Folds a patch into a still-queued, not-yet-acknowledged `create`
   * command matching `matches` — used when the user edits an entity before
   * its `create` command has synced (so there is no server id to address
   * an `update` command to yet). Returns whether a pending create that has
   * not left this client was found.
   *
   * `amendPendingCreate` validates the merged payload per entity (issue
   * #138) and leaves the still-queued create untouched if it doesn't match
   * or cannot be written. That fails, and `runIntention` shows it and counts
   * the edit as not saved: returning `false` here would make
   * `syncUpsertByKey` fall through to `syncCreate` and enqueue a *second*,
   * duplicate create for the same entity.
   */
  function mergeIntoPendingCreateEffect(
    entityType: SyncEntityType,
    matches: PendingCreateMatch,
    patch: Record<string, unknown>,
  ): SyncEffect<boolean, ClientStorageError | InvalidCommandError> {
    return Effect.gen(function* () {
      if (!isReady()) return false
      const pending = yield* findPendingCreate(entityType, matches)
      if (!pending) return false
      return yield* amendPendingCreate(pending.seq, patch)
    })
  }

  /**
   * Cancels a still-queued, not-yet-acknowledged `create` command matching
   * `matches` — used when the user deletes an entity before its `create`
   * command has synced. Returns whether one that has not left was found.
   */
  function cancelPendingCreateEffect(
    entityType: SyncEntityType,
    matches: PendingCreateMatch,
  ): SyncEffect<boolean, ClientStorageError> {
    return Effect.gen(function* () {
      if (!isReady()) return false
      const pending = yield* findPendingCreate(entityType, matches)
      if (!pending) return false
      if (!(yield* discardOutboxEntry(pending.seq))) return false
      pendingCount.value = yield* countDurableWork()
      return true
    })
  }

  /**
   * Re-evaluates a link-owned movement after a server conflict. It waits for
   * the running cycle to end, pulls the server's newer rows and only then
   * asks the link module to rebuild the command from the current movement —
   * never from the patch the conflicted command carried (#489).
   */
  async function recoverLinkCommands(
    conflicts: ReadonlyArray<{ movementId: string; instrumentId: string }>,
  ): Promise<void> {
    try {
      await syncNow()
      if (!canReachServer() || connection.value === 'offline') return
      await pullChanges()
    } catch (error) {
      lastError.value = errorMessage(error, 'No se pudo releer los movimientos vinculados.')
      return
    }
    if (!canReachServer()) return
    try {
      const { recoverLinkedMovement } = await import('../lib/client/instrument-link')
      for (const conflict of conflicts) {
        try {
          await run(recoverLinkedMovement(conflict))
        } catch (error) {
          lastError.value = errorMessage(error, 'No se pudo reintentar la vinculación.')
          showToast('No se pudo reintentar la vinculación de un movimiento.')
        }
      }
    } catch (error) {
      lastError.value = errorMessage(error, 'No se pudo reintentar la vinculación.')
    }
  }

  /** What the queue holds now: `pendingCount` follows a write a moment later. */
  async function recountPending(): Promise<number> {
    if (isReady()) pendingCount.value = await run(countDurableWork())
    return pendingCount.value
  }

  async function prepareLogout(): Promise<void> {
    // La cola del demo nunca se envía y nunca se borra al salir (#603/#606):
    // cerrar sesión sin cuenta conserva los cambios del demo.
    if (isLocalDemo()) return
    await syncNow()
    if ((await recountPending()) > 0) {
      throw new Error(
        'No se pudieron sincronizar todos los cambios. Puedes quedarte o descartarlos y salir.',
      )
    }
  }

  /** Called only after synchronization or an explicit discard decision. */
  async function logout(options: { discardPending?: boolean } = {}): Promise<void> {
    if (!options.discardPending) await prepareLogout()
    stop()
    readModel = null
    rememberedQuotes = {}
    const leavingUserId = userId.value
    const leavingRuntime = runtime
    runtime = null
    // Close this page's connections before deleting the databases: an open
    // connection would block the deletion.
    await leavingRuntime?.dispose()
    if (leavingUserId && leavingUserId !== DEMO_USER_ID) {
      await runDetachedEffect(wipeAllClientData(leavingUserId))
      resetLinkTargets(leavingUserId)
    }
    initialized = false
    sessionExpired.value = false
    userId.value = null
    email.value = null
    revision.value = 0
    pendingCount.value = 0
    intents.value = []
    dismissUnsaved()
    removedNames.clear()
    droppedAdvances = []
    advancesDue = false
    syncStatus.value = 'idle'
  }

  function dismissUnsaved(): void {
    unsavedChanges.value = []
  }

  return {
    userId,
    email,
    connection,
    syncStatus,
    revision,
    pendingCount,
    lastError,
    unsavedChanges,
    unsavedNotice,
    dismissUnsaved,
    sessionExpired,
    lastCheckedAt,
    startupPending,
    intents,
    failedIntentCount,
    init,
    resetDemo,
    enqueueCommand,
    readMovementPublications,
    flush,
    syncNow,
    /** The commands still waiting to be sent, oldest first (the Datos queue). */
    listPending,
    /** Reloads the whole read model after a server-side write (integration import and link). */
    refreshFromServer: () => syncNow({ full: true }),
    dispose,
    prepareLogout,
    recountPending,
    logout,
    acceptIntent,
    publishIntentCommands,
    listIntents,
    findQueuedUserInstrumentCommand,
    completeIntentStep,
    failIntent,
    retryIntent,
    discardIntent,
    resumePendingIntents,
    // The intention edge (#625): effects for the modules below this store,
    // and the only runner those modules' callers use.
    runEffect,
    runIntention,
    refreshRulesAgain,
    queueShownSettings,
    queueShown,
    publishShown,
    runInstrumentLinkBackground,
    enqueueCommandEffect,
    enqueueAllEffect,
    publishMovementCommandsEffect,
    readMovementPublicationsEffect,
    acceptIntentEffect,
    acceptPendingConfirmationEffect,
    publishIntentCommandsEffect,
    listIntentsEffect,
    findIntentCommandEffect,
    findQueuedUserInstrumentCommandEffect,
    completeIntentStepEffect,
    reopenIntentStepEffect,
    markIntentWaitingEffect,
    failIntentEffect,
    cancelIntentStepEffect,
    retryIntentEffect,
    discardIntentEffect,
    deleteIntentEffect,
    getSettingsVersionEffect,
    seenSettingsEffect,
    peekPendingCreateEffect,
    confirmedRuleVersion,
    serverMayHaveEffect,
    abandonIntentEffect,
    peekPendingCreateIdEffect,
    sentCreateIdEffect,
    mergeIntoPendingCreateEffect,
    cancelPendingCreateEffect,
    serverPendingMovementEffect,
    serverTransactionEffect,
    dropServerEntityEffect,
    renderReadModelEffect,
    repaintSaved,
    adoptIntentResolutionEffect,
    notify,
  }
})

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return fallback
}
