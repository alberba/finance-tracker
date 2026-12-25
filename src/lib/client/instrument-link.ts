/**
 * Durable instrument link (#489/#490/#491).
 *
 * The caller expresses one intention — "link these movements to this
 * instrument" — and this module owns the rest: persisting the fixed targets
 * before reporting acceptance, saving the private quote configuration, waiting
 * for the catalog reference, publishing each movement from its **current**
 * state with the persisted generation, and resuming after a reload or a
 * reconnection.
 *
 * Acceptance is durable: the optimistic projection the UI shows immediately is
 * labelled `local-saved`/`sending`, never "confirmed". Confirmation is only the
 * server's acknowledgement, absorbed into the cache before the queue retires
 * the command.
 *
 * A quote configured moments ago has no catalog reference yet (#491). The
 * configuration becomes one of the intent's own steps — either a command
 * adopted from the queue (the one `addInstrument` already wrote) or a fresh
 * command accepted/published in the acceptance transaction — and the movement
 * steps stay pending until the reference exists. A missing cache entry is a
 * temporary wait (`waiting: catalog`), never a failed link: the confirmation
 * absorbed from the sync response (or the bootstrap it triggers) is what
 * resolves the reference and publishes the movements.
 */

import {
  findInstrumentByIdentity,
  unlinkedMovementIdsForInstrument,
} from '../../domain/investment/symbol-matching'
import { Cause, Effect } from 'effect'

import type { Instrument, Transaction } from '../../scripts/types'
import { isTrade } from '../../domain/transactions/movement-types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { newId } from './ids'
import { isReadOnlyDemoActive } from './demo-source'
import {
  isUnresolvedIntent,
  type AdoptIntentCommandInput,
  type DurableIntentView,
  type IntentCommandInput,
  type IntentPayload,
} from './durable-intents'
import { forgetLinkTargets, rememberLinkTargets } from './link-targets'
import { buildMovementData, movementFingerprint } from './movement-commands'
import type { IntentionError } from './command-mapping'
import type { ClientRuntimeServices } from './runtime'
import {
  movementPublicationWriterId,
  type MovementPublicationInput,
  type MovementPublicationRecord,
} from './movement-publication'
import type { OutboxCommandInput } from './outbox'
import { rowKey, type UnsavedChange } from './unsaved-changes'

/** The intent step that carries the private quote configuration. */
export const LINK_CONFIGURATION_STEP = 'configuration'

export interface InstrumentLinkRequest {
  instrumentId: string
  onError: (message: string) => void
}

export interface InstrumentLinkAcceptance {
  /** Movements fixed at click time (the optimistic projection the UI shows). */
  targets: number
  /** True once the intent and its fixed ids are durable in this browser. */
  accepted: boolean
}

/**
 * Runs the user's "Vincular movimientos" action. Resolves once the intent and
 * its fixed targets are persisted; the publication continues in the
 * background and reports failures through the intent record and `onError`.
 */
export function linkInstrumentMovements(
  request: InstrumentLinkRequest,
): Effect.Effect<InstrumentLinkAcceptance, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const financialStore = useFinancialStateStore()
    const syncStore = useSyncStore()
    const instrument = financialStore.instruments.find((item) => item.id === request.instrumentId)
    if (!instrument) return { targets: 0, accepted: false }
    const targetIds = unlinkedMovementIdsForInstrument(financialStore.transactions, instrument)
    if (targetIds.length === 0) return { targets: 0, accepted: false }

    const ownerId = syncStore.userId
    if (!ownerId || isReadOnlyDemoActive()) {
      // No authenticated sync this page (unit fixtures, demo): the optimistic
      // link is all there is, exactly as before.
      applyOptimisticLink(instrument.id, targetIds)
      return { targets: targetIds.length, accepted: false }
    }

    const dependency = yield* captureConfigurationDependency(instrument)
    const trackingId = dependency.trackingId
    // Durable acceptance comes first: nothing is reported or projected as
    // accepted until the intent, its original ids and its configuration
    // dependency are in IndexedDB.
    const accepted = yield* syncStore.acceptIntentEffect({
      kind: 'instrumentLink',
      ownerUserId: ownerId,
      targetIds,
      steps: [...(dependency.acceptance ? [LINK_CONFIGURATION_STEP] : []), ...targetIds],
      // The accepted private configuration travels with the intent (scalar
      // fields: the payload is not a place for a structured snapshot). It lets
      // a definitive configuration failure be retried after a reload even when
      // the quote never reached the server and left the local projection.
      payload: {
        instrumentId: instrument.id,
        instrument: JSON.stringify(liveConfiguration(instrument).definition),
        // The instrument each target pointed at when the link was requested:
        // a different one later is a later explicit link, which wins.
        targetInstruments: JSON.stringify(
          Object.fromEntries(
            targetIds.map((id) => [
              id,
              financialStore.transactions.find((tx) => tx.id === id)?.instrumentId ?? null,
            ]),
          ),
        ),
        ...(trackingId ? { trackingId } : {}),
      },
      ...(dependency.acceptance ?? {}),
    })
    if (!accepted) return { targets: targetIds.length, accepted: false }

    applyOptimisticLink(instrument.id, targetIds)
    rememberLinkTargets(ownerId, targetIds, instrument.id)
    // Acceptance is durable and already reported; execution continues in the
    // background through the store action that owns the runner (#625 review:
    // intention modules never run effects themselves).
    void syncStore.runInstrumentLinkBackground(
      accepted.intent.id,
      ownerId,
      instrument.id,
      request.onError,
    )
    return { targets: targetIds.length, accepted: true }
  })
}

interface ConfigurationDependency {
  /**
   * The commands step to accept with the intent. `adopt` takes over the
   * command `addInstrument` already queued; `commands` publishes a fresh one
   * in the same transaction. `null` when the server already has the link.
   */
  acceptance: { adopt: AdoptIntentCommandInput[] } | { commands: IntentCommandInput[] } | null
  /**
   * The tracking row the configuration command creates/updates: once its
   * acknowledgement is absorbed, the row's `instrumentId` is the resolved
   * catalog id (identity may have resolved to an existing catalog row).
   */
  trackingId?: string
}

/**
 * Whether the movement commands need the confirmed catalog reference, and the
 * configuration work that will produce it. Since #622 the instrument's own
 * id IS the catalog id: what may still be missing is its tracking link on
 * the server (the `userInstrument` create), queued ahead of the movements.
 */
function captureConfigurationDependency(
  instrument: Instrument,
): Effect.Effect<ConfigurationDependency, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    // A just-added instrument's own create may still be queueing: let it land
    // so it can be adopted instead of duplicated by the intent.
    // No pinia here (unit fixtures): nothing to settle.
    yield* Effect.promise(async () => {
      const { useMarketStore } = await import('../../stores/market')
      await useMarketStore().flushConfigurationWrites()
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.void,
      ),
    )
    // A tracking link the server has acknowledged is in the State with its
    // id and version (#624); a merely queued create is adopted below instead.
    if (instrument.trackingId && typeof instrument.version === 'number')
      return { acceptance: null, trackingId: instrument.trackingId }
    const queued = yield* syncStore.findQueuedUserInstrumentCommandEffect(instrument.id, null)
    if (queued && queued.action !== 'remove')
      return {
        acceptance: { adopt: [{ step: LINK_CONFIGURATION_STEP, seq: queued.seq }] },
        trackingId: queued.entityId || undefined,
      }
    const command = buildConfigurationCommand(liveConfiguration(instrument))
    return {
      acceptance: { commands: [{ step: LINK_CONFIGURATION_STEP, command }] },
      trackingId:
        command.action === 'create'
          ? String((command.data as { id?: unknown }).id ?? '') || undefined
          : undefined,
    }
  })
}

/**
 * The link is on the server: its ficha is in the absorbed cache (pending
 * commands do not count — their client-minted catalog id may still be
 * resolved to an existing catalog row by identity). A merely queued create
 * is adopted as the configuration step instead (see capture above).
 */
function instrumentLinkReady(instrumentId: string): boolean {
  // The link is on the server when the State's instrument carries an
  // acknowledged tracking link (id + version, #624); a queued create
  // projects without a version and does not count.
  const instrument = useFinancialStateStore().state.instruments.find(
    (item) => item.id === instrumentId,
  )
  return !!instrument?.trackingId && typeof instrument.version === 'number'
}

/**
 * The catalog id the intent's instrument has after a refresh: a locally
 * created instrument's provisional id may have resolved (by symbol +
 * market identity) to a catalog row another device created first.
 */
function resolveLinkInstrumentId(intentInstrumentId: string, payload: IntentPayload): string {
  const trackingId = payload.trackingId
  if (typeof trackingId === 'string' && trackingId) {
    const linked = useFinancialStateStore().state.instruments.find(
      (item) => item.trackingId === trackingId,
    )
    if (linked) return linked.id
  }
  const financialStore = useFinancialStateStore()
  const source =
    persistedConfiguration(payload) ??
    (() => {
      const instrument = financialStore.instruments.find((item) => item.id === intentInstrumentId)
      return instrument ? liveConfiguration(instrument) : null
    })()
  if (!source) return intentInstrumentId
  const definition = source.definition
  const found = findInstrumentByIdentity(
    financialStore.instruments,
    String(definition.symbol ?? ''),
    typeof definition.market === 'string' ? definition.market : undefined,
    typeof definition.type === 'string' ? (definition.type as Instrument['type']) : undefined,
  )
  return found?.id ?? intentInstrumentId
}

interface ConfigurationSource {
  instrumentId: string
  definition: Record<string, unknown>
}

const CATALOG_FIELDS = ['symbol', 'market', 'type', 'currency', 'provider', 'quoteSymbol'] as const

function catalogDefinition(instrument: Instrument): Record<string, unknown> {
  return {
    symbol: instrument.symbol,
    market: instrument.market,
    type: instrument.type,
    currency: instrument.currency,
    provider: instrument.provider ?? null,
    quoteSymbol: instrument.quoteSymbol ?? null,
  }
}

/** The catalog definition as it lives in the financial state right now. */
function liveConfiguration(instrument: Instrument): ConfigurationSource {
  return { instrumentId: instrument.id, definition: catalogDefinition(instrument) }
}

/** The definition accepted with the intent, for rebuilding after a reload. */
function persistedConfiguration(payload: IntentPayload): ConfigurationSource | null {
  const { instrumentId, instrument: raw } = payload
  if (typeof instrumentId !== 'string' || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const definition: Record<string, unknown> = {}
    for (const field of CATALOG_FIELDS) {
      const value = (parsed as Record<string, unknown>)[field]
      if (value !== undefined) definition[field] = value
    }
    return { instrumentId, definition }
  } catch {
    return null
  }
}

/**
 * Builds the tracking-link command from the accepted definition — the live
 * instrument when it still exists (later edits win), else the copy carried
 * by the intent. It is a `create` while the link has never reached the
 * server and an `update` (of the catalog row) once it exists.
 */
function buildConfigurationCommand(source: ConfigurationSource): OutboxCommandInput {
  // The acknowledged tracking link is the State instrument's (`trackingId`
  // + seen `version`, #624); without one the link has never reached the
  // server and this is its create.
  const instrument = useFinancialStateStore().state.instruments.find(
    (item) => item.id === source.instrumentId,
  )
  if (!instrument?.trackingId || typeof instrument.version !== 'number') {
    return {
      action: 'create',
      entityType: 'userInstrument',
      data: {
        id: newId(),
        instrumentId: source.instrumentId,
        ...source.definition,
      },
    }
  }
  return {
    action: 'update',
    entityType: 'userInstrument',
    entityId: instrument.trackingId,
    baseVersion: instrument.version,
    patch: source.definition,
  }
}

function applyOptimisticLink(instrumentId: string, targetIds: readonly string[]): void {
  const financialStore = useFinancialStateStore()
  financialStore.commitState((draft) => {
    for (const id of targetIds) {
      const transaction = draft.transactions.find((item) => item.id === id)
      if (transaction) transaction.instrumentId = instrumentId
    }
  })
}

interface InstrumentLinkExecution {
  intentId: string
  ownerId: string
  instrumentId: string
  onError: InstrumentLinkRequest['onError']
}

export function executeInstrumentLink(
  execution: InstrumentLinkExecution,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  const syncStore = useSyncStore()
  const stillOwner = () => syncStore.userId === execution.ownerId && !isReadOnlyDemoActive()
  const run = Effect.gen(function* () {
    yield* resumeLinkIntent(execution.intentId)
    if (!stillOwner()) return
    // Publishing is local; this just starts sending. There is no manual sync
    // step in the link protocol: an offline link stays queued and a later
    // startup/reconnection resumes it from the intent.
    void syncStore.syncNow()
  })
  return run.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.gen(function* () {
            const error = Cause.squash(cause)
            const message = error instanceof Error ? error.message : String(error)
            yield* syncStore
              .failIntentEffect(execution.intentId, message)
              .pipe(Effect.orElseSucceed(() => undefined))
            execution.onError(message)
          }),
    ),
  )
}

/**
 * Resumes every unresolved link intent. Called from startup and reconnection;
 * it never adds targets and never replays a stored movement snapshot: each
 * target is rebuilt from the movement's current state. `downloaded` says the
 * server's state was just read: only then is what a link lacks known to be gone.
 */
export function resumeInstrumentLinks(
  options: { downloaded?: boolean } = {},
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return
    const syncStore = useSyncStore()
    if (!syncStore.userId) return
    const views = yield* syncStore.listIntentsEffect()
    for (const view of views) {
      if (view.intent.kind !== 'instrumentLink') continue
      if (view.intent.ownerUserId !== syncStore.userId) continue
      // A terminal intent (confirmed or fully discarded) can no longer publish a
      // link: forget its page-local targets instead of keeping them forever.
      if (!isUnresolvedIntent(view.intent) || stepsSettled(view)) {
        forgetLinkTargets(view.intent.ownerUserId, view.intent.targetIds)
        continue
      }
      // The link's expected instrument is a page-local fact; rehydrate it after
      // a reload so an ordinary edit that clears the instrument is still
      // recorded as the user's later explicit unlink.
      const linkedInstrumentId = view.intent.payload.instrumentId
      if (typeof linkedInstrumentId === 'string') {
        rememberLinkTargets(view.intent.ownerUserId, view.intent.targetIds, linkedInstrumentId)
      }
      if (options.downloaded && (yield* settleIfOrphaned(view))) continue
      // A definitive failure waits for the user's explicit retry; a discard
      // waits for reconciliation of whatever request is still in flight.
      if (view.intent.failure || view.intent.discardRequested) continue
      yield* resumeLinkIntent(view.intent.id)
    }
  })
}

/**
 * Settles a link that a restored backup left without its instrument, or without some movements:
 * those were refused, and said, already, and the rest are linked. Any other refusal waits for the
 * user's retry. An instrument is only gone if it is still missing after waiting for it once.
 */
function settleIfOrphaned(
  view: DurableIntentView,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const { intent, steps } = view
    const { instrumentId } = intent.payload
    if (typeof instrumentId !== 'string' || intent.discardRequested) return false
    const configuration = steps.find((step) => step.step === LINK_CONFIGURATION_STEP)
    if (configuration && configuration.state !== 'confirmed') return false
    if (
      intent.waitingFor === 'catalog' &&
      !instrumentLinkReady(resolveLinkInstrumentId(instrumentId, intent.payload))
    ) {
      const symbol = persistedConfiguration(intent.payload)?.definition.symbol
      const lost: UnsavedChange = {
        key: rowKey('userInstrument', instrumentId),
        ...(symbol ? { name: String(symbol) } : {}),
        reason: 'la cotización ya no existe',
      }
      if (!(yield* syncStore.abandonIntentEffect(intent.id, [lost]))) return false
      forgetLinkTargets(intent.ownerUserId, intent.targetIds)
      return true
    }
    const refused = steps.filter((step) => step.state === 'failed')
    if (refused.length === 0) return false
    for (const { step } of refused) {
      if (yield* syncStore.serverMayHaveEffect('transaction', step)) return false
    }
    // Resuming cancels the targets that no longer exist.
    yield* syncStore.retryIntentEffect(intent.id)
    yield* resumeLinkIntent(intent.id)
    return true
  })
}

function resumeLinkIntent(
  intentId: string,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const financialStore = useFinancialStateStore()
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view || !isUnresolvedIntent(view.intent)) return
    if (view.intent.failure || view.intent.discardRequested) return
    const instrumentId = view.intent.payload.instrumentId
    if (typeof instrumentId !== 'string') return

    // The private configuration is the first dependency: the movement's
    // operation must carry the server's catalog reference, never the local id.
    const configuration = view.steps.find((step) => step.step === LINK_CONFIGURATION_STEP)
    if (configuration) {
      if (configuration.state === 'failed' || configuration.state === 'cancelled') return
      if (configuration.state === 'queued' || configuration.state === 'sending') {
        if (yield* syncStore.findIntentCommandEffect(intentId, LINK_CONFIGURATION_STEP)) {
          // The queue owns it; the flush confirms it and the resume that follows
          // the confirmation wakes the movement steps.
          return
        }
        // Its command disappeared before it was acknowledged. If the link
        // already exists the effect is there; otherwise rebuild the same
        // content as a fresh (idempotent) attempt.
        if (instrumentLinkReady(instrumentId)) {
          yield* syncStore.completeIntentStepEffect(intentId, LINK_CONFIGURATION_STEP)
        } else {
          yield* syncStore.reopenIntentStepEffect(intentId, LINK_CONFIGURATION_STEP)
        }
        yield* resumeLinkIntent(intentId)
        return
      }
      if (configuration.state === 'pending') {
        if (instrumentLinkReady(instrumentId)) {
          yield* syncStore.completeIntentStepEffect(intentId, LINK_CONFIGURATION_STEP)
          yield* resumeLinkIntent(intentId)
          return
        }
        const instrument = financialStore.instruments.find((item) => item.id === instrumentId)
        const queued = yield* syncStore.findQueuedUserInstrumentCommandEffect(instrumentId, null)
        if (!instrument && queued?.action === 'remove') {
          // The user deleted the quote while the link waited: its later choice
          // wins instead of resurrecting the configuration.
          yield* syncStore.failIntentEffect(
            intentId,
            'La cotización se eliminó; descarta la vinculación.',
          )
          return
        }
        const source = instrument
          ? liveConfiguration(instrument)
          : persistedConfiguration(view.intent.payload)
        if (!source) {
          yield* syncStore.failIntentEffect(
            intentId,
            'La cotización ya no existe en este dispositivo.',
          )
          return
        }
        const command = buildConfigurationCommand(source)
        const published = yield* syncStore.publishIntentCommandsEffect(intentId, [
          { step: LINK_CONFIGURATION_STEP, command },
        ])
        if (published?.published.length) {
          void syncStore.syncNow()
        } else if (published) {
          // Another tab already moved the step forward; its confirmation wakes us.
          yield* syncStore.markIntentWaitingEffect(intentId, 'catalog')
        }
        return
      }
    }

    const resolvedInstrumentId = resolveLinkInstrumentId(instrumentId, view.intent.payload)
    if (!instrumentLinkReady(resolvedInstrumentId)) {
      // Temporary: the confirmation that creates the link is either in flight
      // (configuration step queued) or pending a cache refresh.
      yield* syncStore.markIntentWaitingEffect(intentId, 'catalog')
      void syncStore.syncNow()
      return
    }
    const pending = view.steps.filter(
      (step) => step.state === 'pending' && step.step !== LINK_CONFIGURATION_STEP,
    )
    if (pending.length === 0) return
    for (const step of pending) {
      yield* publishLinkedTarget(
        intentId,
        resolvedInstrumentId,
        step.step,
        financialStore.currency,
        instrumentId,
        expectedInstrumentFor(view.intent.payload, step.step),
      )
    }
  })
}

/** The instrument a target pointed at when the link was requested, if recorded. */
function expectedInstrumentFor(payload: IntentPayload, movementId: string): string | null {
  try {
    const parsed = JSON.parse(String(payload.targetInstruments ?? '{}')) as Record<string, unknown>
    const value = parsed[movementId]
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

function publishLinkedTarget(
  intentId: string,
  instrumentId: string,
  movementId: string,
  currency: string,
  acceptedInstrumentId: string,
  expectedInstrumentId: string | null,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const financialStore = useFinancialStateStore()
    const syncStore = useSyncStore()
    const writerId = movementPublicationWriterId()
    let attempts = 0
    let refreshed = false
    while (attempts < 3) {
      attempts += 1
      const movement = financialStore.transactions.find((item) => item.id === movementId)
      if (!movement || !isTrade(movement.type)) {
        // Deleted or no longer an investment: the continuation must not
        // resurrect it. The cancelling transaction is the durable record.
        yield* syncStore.cancelIntentStepEffect(intentId, movementId)
        return
      }

      const record = (yield* syncStore.readMovementPublicationsEffect([movementId])).get(movementId)
      if (!isCompatible(record, instrumentId, acceptedInstrumentId, expectedInstrumentId)) {
        yield* syncStore.cancelIntentStepEffect(intentId, movementId)
        return
      }
      if (
        movement.instrumentId &&
        movement.instrumentId !== instrumentId &&
        movement.instrumentId !== acceptedInstrumentId &&
        movement.instrumentId !== expectedInstrumentId
      ) {
        // A later explicit link to another instrument wins over this intent.
        yield* syncStore.cancelIntentStepEffect(intentId, movementId)
        return
      }
      // Sin un registro de publicación incompatible (comprobado arriba), un
      // instrumento distinto en el movimiento es su estado previo a vincular
      // —también si apunta a otro catálogo con el mismo símbolo—: se reapunta.

      // The pull that confirms the configuration rebuilds the state from the
      // server, where this not-yet-published link is absent. Re-apply the
      // link's own intent; a later explicit unlink is already an incompatible
      // record and was rejected above.
      financialStore.commitState((draft) => {
        const transaction = draft.transactions.find((item) => item.id === movementId)
        if (transaction) transaction.instrumentId = instrumentId
      })
      const live = financialStore.transactions.find((item) => item.id === movementId)
      if (!live || !isTrade(live.type)) {
        yield* syncStore.cancelIntentStepEffect(intentId, movementId)
        return
      }
      const fingerprint = movementFingerprint(live)

      if (
        !refreshed &&
        record &&
        record.writerId !== writerId &&
        record.fingerprint !== fingerprint
      ) {
        // Another tab published a state this tab has not seen. Flush and pull
        // before rebuilding, so the command carries the current state instead of
        // overwriting it. Offline, or with the session expired, that read cannot be
        // trusted: leave the target pending for a later retry rather than publish a stale command.
        refreshed = true
        if (!(yield* refreshBeforeRebuild(syncStore))) return
        continue
      }

      const data = yield* buildMovementData(live, currency)
      if (!data) {
        // A required private reference (account/category) is still unresolved;
        // keep the intent pending instead of publishing an incomplete command.
        yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
        return
      }
      const input: MovementPublicationInput = {
        movementId,
        plan: {
          action: 'update',
          patch: data,
          ...(typeof live.version === 'number'
            ? { ref: { entityId: movementId, baseVersion: live.version } }
            : {}),
        },
        origin: 'instrumentLink',
        type: live.type,
        instrumentId,
        fingerprint,
        expectedGeneration: record?.generation ?? 0,
        link: { instrumentId },
        intent: { intentId, step: movementId },
      }
      const [result] = yield* syncStore.publishMovementCommandsEffect([input])
      if (!result) return
      if (result.outcome === 'published' || result.outcome === 'skipped') return
      if (result.outcome === 'unresolved') {
        yield* syncStore.markIntentWaitingEffect(intentId, 'private-configuration')
        return
      }
      // Stale: the persisted generation moved after this attempt was built.
      if (!isCompatible(result.record, instrumentId, acceptedInstrumentId, expectedInstrumentId)) {
        yield* syncStore.cancelIntentStepEffect(intentId, movementId)
        return
      }
      if (result.record?.writerId === writerId) continue
      if (refreshed) return
      refreshed = true
      if (!(yield* refreshBeforeRebuild(syncStore))) return
    }
  })
}

/**
 * Pulls the other tab's state before rebuilding a movement, unless a sync
 * cycle is already running: this runs from that cycle's own resume hook, so
 * awaiting `syncNow()` there would wait on the cycle it belongs to. The
 * pending target is then retried after the cycle pulls.
 */
function refreshBeforeRebuild(
  syncStore: ReturnType<typeof useSyncStore>,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (syncStore.syncStatus === 'syncing') return false
    yield* Effect.promise(() => syncStore.syncNow())
    return syncStore.connection !== 'offline' && !syncStore.sessionExpired
  })
}

/**
 * A record that makes the link's old continuation lose: a deleted movement,
 * a type that is no longer investment, or an explicit later link/unlink.
 */
function isCompatible(
  record: MovementPublicationRecord | undefined,
  instrumentId: string,
  acceptedInstrumentId: string = instrumentId,
  expectedInstrumentId: string | null = null,
): boolean {
  if (!record) return true
  if (record.status === 'deleted') return false
  if (!isTrade(record.type)) return false
  if (record.unlinked) return false
  if (
    record.instrumentId !== null &&
    record.instrumentId !== instrumentId &&
    record.instrumentId !== acceptedInstrumentId &&
    record.instrumentId !== expectedInstrumentId
  )
    return false
  return true
}

export interface LinkedMovementConflict {
  movementId: string
  instrumentId: string
}

/**
 * Re-evaluates a link-owned command from the previous build that carries no
 * durable intent yet (#489 queues upgraded from version 2). New links always
 * carry an intent and are recovered by `resumeInstrumentLinks`.
 */
export function recoverLinkedMovement(
  conflict: LinkedMovementConflict,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return false
    const financialStore = useFinancialStateStore()
    const syncStore = useSyncStore()
    const record = (yield* syncStore.readMovementPublicationsEffect([conflict.movementId])).get(
      conflict.movementId,
    )
    if (!isCompatible(record, conflict.instrumentId)) return false
    const movement = financialStore.transactions.find(
      (item): item is Transaction => item.id === conflict.movementId,
    )
    if (!movement || !isTrade(movement.type)) return false
    if (!movement.instrumentId) {
      financialStore.commitState((draft) => {
        const transaction = draft.transactions.find((item) => item.id === conflict.movementId)
        if (transaction) transaction.instrumentId = conflict.instrumentId
      })
    }
    const live = financialStore.transactions.find((item) => item.id === conflict.movementId)
    if (!live || !isTrade(live.type)) return false
    if (live.instrumentId && live.instrumentId !== conflict.instrumentId) return false
    const data = yield* buildMovementData(live, financialStore.currency)
    if (!data) return false
    const [result] = yield* syncStore.publishMovementCommandsEffect([
      {
        movementId: conflict.movementId,
        plan: {
          action: 'update',
          patch: data,
          ...(typeof live.version === 'number'
            ? { ref: { entityId: conflict.movementId, baseVersion: live.version } }
            : {}),
        },
        origin: 'instrumentLink',
        type: live.type,
        instrumentId: conflict.instrumentId,
        fingerprint: movementFingerprint(live),
        expectedGeneration: record?.generation ?? 0,
        link: { instrumentId: conflict.instrumentId },
      },
    ])
    // A stale outcome means another publication superseded this re-evaluation;
    // never overwrite it with the payload built here.
    return result?.outcome === 'published'
  })
}

/** No step can still publish or wait: a finalized discard or a confirmation. */
function stepsSettled(view: DurableIntentView): boolean {
  return view.steps.every((step) => step.state === 'confirmed' || step.state === 'cancelled')
}
