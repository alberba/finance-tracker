/**
 * Durable rule writes: creating, editing, pausing, deleting and refreshing a
 * recurring rule together with the pendings it generates (#493).
 *
 * The caller (the recurring store) makes the financial decisions — it builds
 * the accepted rule, runs the pure calendar generator and decides which
 * occurrences are new. This module receives that decision and hides the rest:
 * the durable order (rule, then the pendings that reference it, then the
 * calendar advance), reference resolution, retries and progress. The store no
 * longer owns closures, phase flags or a job queue.
 *
 * Ordering guarantees, all of them written to the same per-user queue database
 * in separate IndexedDB transactions so an interrupted save can be resumed:
 *
 * - The rule command is published before any pending command, and a pending's
 *   `recurringRuleId` is resolved from that queued create (its client id *is*
 *   the server id, ADR 0001) or from the confirmed row. No remote
 *   acknowledgement is awaited.
 * - Every pending command is durable in the outbox before the calendar step is
 *   published. A restart between phases resumes the stored intent, so the
 *   generator never has to guess whether an occurrence was already saved.
 * - Deleting a rule only publishes the rule `remove`: the server deletes the
 *   rule's open unfulfilled occurrences and keeps the fulfilled ones as
 *   history (#656), so queueing pending updates behind it would only produce
 *   `not_found` noise. Unresolved intents of the same rule are discarded first
 *   so no queued command can resurrect it.
 *
 * The intent payload keeps the decided rule, its accepted occurrences and the
 * pre/post-calendar values as JSON. It is the reconstructible record #487 asks
 * for, and it never stores an old copy of a movement.
 *
 * Boundary (ADR-0006, #625): this module returns effects; the recurring
 * store's actions run them through the sync store's runner and show their
 * typed failures. The Effect-based storage protocol stays in
 * `durable-intents`/`outbox`; only the small vocabulary in
 * `recurring-intent-support.ts` is shared with the pending-confirmation module.
 */

import { Effect } from 'effect'

import type { PendingMovement, RecurringRule, TransactionType } from '../../scripts/types'
import { carriesDestination, isTrade } from '../../domain/transactions/movement-types'
import {
  distinctAccountingMonth,
  withRuleChanges,
  type RecurringRuleChanges,
} from '../../domain/recurring/pending'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import { awaitQueuedCreate, syncUpdate, type IntentionError } from './command-mapping'
import type { ClientRuntimeServices } from './runtime'
import { isReadOnlyDemoActive } from './demo-source'
import {
  type DurableIntentView,
  isUnresolvedIntent,
  type DurableIntentState,
  type IntentCommandInput,
  type IntentPayload,
  type IntentStepState,
  type IntentWaitReason,
} from './durable-intents'
import { CREATED_VERSION, type OutboxCommandInput } from './outbox'
import {
  RECONCILING_MESSAGE,
  awaitInstrumentTracking,
  hasTemplateReferences,
  isDurableStep,
  mintNonce,
  needsExplicitRetry,
  operationData,
  stepOf,
} from './recurring-intent-support'
import { rowKey, type UnsavedChange } from './unsaved-changes'

const RECURRING_RULE_WRITE_KIND = 'recurringRuleWrite' as const

/** The rule command: create, update, remove, or absent on a pure refresh. */
const RULE_STEP = 'rule'
/** One step per occurrence: a pending command is published alone, atomically. */
const PENDING_STEP_PREFIX = 'pending:'
/** The calendar advance; published only after the pendings step is durable. */
const CALENDAR_STEP = 'calendar'

const INTENT_PREFIX = 'recurringRuleWrite:'

/** `update` pauses or resumes; `edit` changes what the person wrote in the rule. */
type RecurringRuleWriteAction = 'create' | 'update' | 'edit' | 'remove' | 'refresh'

/**
 * The user's already-decided recurring change. Nothing here validates money,
 * resolves references or generates occurrences.
 */
interface RecurringRuleWriteRequest {
  action: RecurringRuleWriteAction
  /** The accepted rule, with the calendar it had before generation. */
  rule: RecurringRule
  /** The occurrences this change generated, each with its own id. */
  pendings: readonly PendingMovement[]
  /**
   * The rule after `generatePendingMovements` advanced it, or `null` when the
   * calendar did not change. Its `lastExecutionDate` / `nextOccurrenceDate`
   * are the last durable step.
   */
  calendar: RecurringRule | null
  /** Of an `edit`: only these fields travel, so what another device changed in the rest stays. */
  changes?: RecurringRuleChanges
}

export interface RecurringRuleWriteOutcome {
  accepted: boolean
  ruleId: string
  /** `null` when there was nothing left to write (a never-synced deletion). */
  intentId: string | null
  reason?: 'storage' | 'invalid'
  message?: string
}

/** The state the status surface renders, without phases, closures or retries. */
export interface RecurringRuleWriteStatus {
  ruleId: string
  intentId: string
  action: RecurringRuleWriteAction
  state: DurableIntentState
  waitingFor: IntentWaitReason | null
  failure: string | null
  discarded: boolean
  steps: Array<{ step: string; state: IntentStepState }>
}

interface PendingMovementWriteOutcome {
  accepted: boolean
}

export interface RecurringRuleWriteDiscard {
  discarded: boolean
  /** Confirmed steps that were kept (a rule already created server-side). */
  kept: number
  message?: string
}

interface StoredRuleWrite {
  action: RecurringRuleWriteAction
  rule: RecurringRule
  pendings: PendingMovement[]
  calendar: RecurringRule | null
  changes?: RecurringRuleChanges
  currency: string
}

type PublicationOutcome = 'published' | 'skipped' | 'blocked' | 'failed' | 'completed'

const recurringRuleWriteIntentId = (ruleId: string, nonce: string): string =>
  `${INTENT_PREFIX}${ruleId}:${nonce}`

const ruleIdFromIntentId = (intentId: string): string | null => {
  if (!intentId.startsWith(INTENT_PREFIX)) return null
  const rest = intentId.slice(INTENT_PREFIX.length)
  const separator = rest.lastIndexOf(':')
  return separator <= 0 ? null : rest.slice(0, separator)
}

// -- public interface ---------------------------------------------------------

/**
 * Accepts a rule change: the intent (with the decided rule, its occurrences
 * and the calendar values) is durable before this resolves, then the module
 * publishes every step whose references can already be resolved. It never
 * waits for the server.
 */
export function saveRecurringRule(
  request: RecurringRuleWriteRequest,
): Effect.Effect<RecurringRuleWriteOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const ownerUserId = syncStore.userId
    if (isReadOnlyDemoActive() || !ownerUserId) {
      // No durable queue in demo/fixtures: the in-memory projection is the only
      // state, so the calendar is applied with the rest of the accepted change.
      projectWrite(request)
      if (request.calendar) applyCalendar(request)
      return { accepted: true, ruleId: request.rule.id, intentId: null }
    }

    const currency = useFinancialStateStore().currency
    const intentId = recurringRuleWriteIntentId(request.rule.id, mintNonce())
    const steps = stepsOf(request)
    // The rule command is built up front so the acceptance can publish it in the
    // same transaction (#490/#491): there is no accepted intent whose first
    // effect is not already durable. A reference that cannot be resolved yet
    // keeps the intent waiting instead of inventing a command.
    const ruleCommand =
      request.action === 'refresh' ? null : yield* buildRuleStepCommand(request, currency)
    const accepted = yield* syncStore.acceptIntentEffect({
      id: intentId,
      kind: RECURRING_RULE_WRITE_KIND,
      ownerUserId,
      targetIds: [request.rule.id],
      steps,
      payload: encodeRequest(request, currency),
      ...(ruleCommand
        ? { commands: [{ step: RULE_STEP, command: ruleCommand }] }
        : request.action === 'refresh'
          ? {}
          : { waitingFor: 'private-configuration' as const }),
    })
    if (!accepted) {
      return {
        accepted: false,
        ruleId: request.rule.id,
        intentId: null,
        reason: 'storage',
        message: syncStore.lastError ?? undefined,
      }
    }
    if (accepted.intent.ownerUserId !== ownerUserId) {
      return {
        accepted: false,
        ruleId: request.rule.id,
        intentId: null,
        reason: 'storage',
        message: 'El cambio pertenece a otra sesión.',
      }
    }

    // The intent payload makes the decision reconstructible from the first
    // moment, so the optimistic projection is safe: a reload re-projects it.
    projectWrite(request)
    // The calendar only advances locally once its command exists (or is already
    // confirmed): an occurrence that is not durable yet must not look covered.
    yield* publishRuleWritesFor(request.rule.id)
    yield* projectFromIntent(intentId)
    return { accepted: true, ruleId: request.rule.id, intentId }
  })
}

/**
 * Deletes a rule. The server removes its open unfulfilled occurrences and
 * keeps fulfilled occurrences as history (#656), so no pending update is
 * enqueued: only the rule `remove` is written, after discarding every
 * unresolved intent of the same rule so nothing can recreate it.
 */
export function removeRecurringRule(
  rule: RecurringRule,
): Effect.Effect<RecurringRuleWriteOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const ownerUserId = syncStore.userId
    if (isReadOnlyDemoActive() || !ownerUserId) {
      projectRemoval(rule.id)
      return { accepted: true, ruleId: rule.id, intentId: null }
    }

    const pendingWrites = (yield* syncStore.listIntentsEffect()).filter(
      (view) =>
        view.intent.kind === RECURRING_RULE_WRITE_KIND &&
        view.intent.ownerUserId === ownerUserId &&
        ruleIdFromIntentId(view.intent.id) === rule.id &&
        isUnresolvedIntent(view.intent),
    )
    for (const view of pendingWrites) yield* syncStore.discardIntentEffect(view.intent.id)

    // Nothing was ever queued for this rule: the deletion has no durable work.
    // The seen version travels on the rule itself (#624), except when it still
    // comes from its own intent: the server may have confirmed it since. Without
    // one, only a still-queued create can still be cancelled by the removal step.
    const seenVersion = latestRuleVersion(rule.id, rule.version)
    const queued =
      seenVersion !== undefined
        ? null
        : yield* syncStore.peekPendingCreateEffect('recurringRule', (data) => data.id === rule.id)
    if (seenVersion === undefined && !queued) {
      projectRemoval(rule.id)
      return { accepted: true, ruleId: rule.id, intentId: null }
    }

    const request: RecurringRuleWriteRequest = {
      action: 'remove',
      rule,
      pendings: [],
      calendar: null,
    }
    const intentId = recurringRuleWriteIntentId(rule.id, mintNonce())
    const ruleCommand =
      seenVersion !== undefined
        ? {
            action: 'remove' as const,
            entityType: 'recurringRule' as const,
            entityId: rule.id,
            baseVersion: seenVersion,
          }
        : null
    const accepted = yield* syncStore.acceptIntentEffect({
      id: intentId,
      kind: RECURRING_RULE_WRITE_KIND,
      ownerUserId,
      targetIds: [rule.id],
      steps: [RULE_STEP],
      payload: encodeRequest(request, useFinancialStateStore().currency),
      ...(ruleCommand
        ? { commands: [{ step: RULE_STEP, command: ruleCommand }] }
        : { waitingFor: 'private-configuration' as const }),
    })
    if (!accepted) {
      return {
        accepted: false,
        ruleId: rule.id,
        intentId: null,
        reason: 'storage',
        message: syncStore.lastError ?? undefined,
      }
    }
    projectRemoval(rule.id)
    yield* publishRuleWritesFor(rule.id)
    return { accepted: true, ruleId: rule.id, intentId }
  })
}

/**
 * Persists one pending edit (or a skip/cancel): the pending command is built
 * here, with the same reference resolution as the rest of the module, and
 * folded into its still-queued create when it has not synced yet. There is no
 * dependent write, so no intent is needed; the outbox transaction is atomic.
 */
export function savePendingMovement(
  pending: PendingMovement,
): Effect.Effect<PendingMovementWriteOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    if (isReadOnlyDemoActive() || !syncStore.userId) {
      projectPending(pending)
      return { accepted: true }
    }
    const ruleId = pending.ruleId
    if (!ruleId) return { accepted: false }
    const data = yield* buildPendingData(pending, useFinancialStateStore().currency, ruleId)
    if (!data) return { accepted: false }
    const saved = yield* syncUpdate('pendingMovement', pending.id, data, pending.version)
    if (saved === false) return { accepted: false }
    projectPending(pending)
    return { accepted: true }
  })
}

/**
 * Re-projects and publishes every accepted rule change that is still
 * unresolved. Called at startup, on reconnection and after a configuration
 * confirmation; it never decides the financial values again. `downloaded` says
 * the server's state was just read: only then is a refused change known to have
 * lost what it depends on.
 */
export function resumeRecurringRuleWrites(
  options: { downloaded?: boolean } = {},
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (isReadOnlyDemoActive()) return
    const syncStore = useSyncStore()
    if (!syncStore.userId) return
    const ruleIds = new Set<string>()
    for (const view of yield* syncStore.listIntentsEffect()) {
      if (view.intent.kind !== RECURRING_RULE_WRITE_KIND) continue
      if (view.intent.ownerUserId !== syncStore.userId) continue
      if (!isUnresolvedIntent(view.intent)) continue
      if (options.downloaded && (yield* abandonIfOrphaned(view))) continue
      const ruleId = ruleIdFromIntentId(view.intent.id)
      if (ruleId) ruleIds.add(ruleId)
    }
    for (const ruleId of ruleIds) yield* publishRuleWritesFor(ruleId)
    yield* pruneSettledRuleWrites()
  })
}

/** How a rule change that cannot be saved is told; nobody asked for a refresh, so it is not. */
function lostWrite(stored: StoredRuleWrite, reason: string | null): UnsavedChange[] {
  const { action, rule } = stored
  if (action === 'refresh' || action === 'remove') return []
  const key = rowKey('recurringRule', rule.id)
  return [{ key, name: rule.description, ...(reason ? { reason } : {}) }]
}

/**
 * Forgets a refused change whose rule the server no longer has or, when that rule never got there,
 * whose accounts or category. Any other refusal waits for the user's explicit retry.
 */
function abandonIfOrphaned(
  view: DurableIntentView,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (!needsExplicitRetry(view)) return false
    const stored = decodeRequest(view.intent.payload)
    if (!stored) return false
    const { rule } = stored
    const neverLanded = stored.action === 'create' && stepOf(view, RULE_STEP)?.state !== 'confirmed'
    const syncStore = useSyncStore()
    const complete = neverLanded
      ? yield* hasTemplateReferences(rule)
      : yield* syncStore.serverMayHaveEffect('recurringRule', rule.id)
    if (complete) return false
    return yield* syncStore.abandonIntentEffect(
      view.intent.id,
      // Steps cancelled without a refusal are the person's own removal of the rule.
      view.intent.failure ? lostWrite(stored, view.intent.failure) : [],
    )
  })
}

/**
 * Publishes the accepted changes of one rule in acceptance order and stops at
 * the first one that is still unresolved. Publishing a newer edit before an
 * older one settles is what lets a late republish of the old command clobber
 * the accepted edit, so the barrier is the ordering guarantee, not an
 * optimisation.
 */
function publishRuleWritesFor(
  ruleId: string,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const accepted = (yield* syncStore.listIntentsEffect())
      .filter(
        (view) =>
          view.intent.kind === RECURRING_RULE_WRITE_KIND &&
          view.intent.ownerUserId === syncStore.userId &&
          ruleIdFromIntentId(view.intent.id) === ruleId,
      )
      .sort((left, right) => left.intent.createdAt.localeCompare(right.intent.createdAt))
    // A conflict puts a toggle back behind a later one, already sent: the later one stands, and
    // the earlier one is neither shown nor sent again.
    const views: typeof accepted = []
    for (const view of accepted) {
      // One discarded halfway stays on record, but has nothing left to show or publish.
      if (isSettled(view)) continue
      if (isSuperseded(view, accepted)) {
        yield* syncStore.completeIntentStepEffect(view.intent.id, RULE_STEP)
      } else views.push(view)
    }
    // The accepted edits are projected in acceptance order, newest last: a
    // change still waiting for an earlier one to settle is durable in its
    // intent and must be visible after a reload even though no command carries
    // it yet.
    const projectAll = (writes: typeof views) =>
      Effect.forEach(
        writes.filter(
          ({ intent }) => isUnresolvedIntent(intent) && !intent.failure && !intent.discardRequested,
        ),
        (view) => projectFromIntent(view.intent.id),
        { discard: true },
      )
    yield* projectAll(views)
    for (const [index, view] of views.entries()) {
      if (!isUnresolvedIntent(view.intent)) continue
      // A definitive failure or an explicit discard is terminal for ordering:
      // the newer accepted change may proceed, and the failure keeps its retry.
      if (view.intent.failure || view.intent.discardRequested) continue
      yield* publishRuleWrite(view.intent.id)
      const after = (yield* syncStore.listIntentsEffect()).find(
        (item) => item.intent.id === view.intent.id,
      )
      if (!after) continue
      if (
        isUnresolvedIntent(after.intent) &&
        !after.intent.failure &&
        !after.intent.discardRequested
      ) {
        // Publishing it has just projected it over the ones accepted after it.
        yield* projectAll(views.slice(index + 1))
        return
      }
    }
  })
}

/**
 * Explicit retry of every failed or discarded rule change for one rule, in
 * acceptance order: the same rule/pending identities, new command attempts
 * only for the steps that need one.
 */
export function retryRecurringRuleWrites(
  ruleId: string,
): Effect.Effect<RecurringRuleWriteOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    if (isReadOnlyDemoActive() || !syncStore.userId) {
      return { accepted: false, ruleId, intentId: null, reason: 'invalid' }
    }
    const views = (yield* syncStore.listIntentsEffect())
      .filter(
        (view) =>
          view.intent.kind === RECURRING_RULE_WRITE_KIND &&
          view.intent.ownerUserId === syncStore.userId &&
          ruleIdFromIntentId(view.intent.id) === ruleId,
      )
      .sort((left, right) => left.intent.createdAt.localeCompare(right.intent.createdAt))
    if (views.length === 0) {
      return { accepted: false, ruleId, intentId: null, reason: 'invalid' }
    }
    let lastIntentId: string | null = null
    for (const view of views) {
      if (view.intent.discardRequested) continue
      const retried = yield* syncStore.retryIntentEffect(view.intent.id)
      if (!retried) {
        return {
          accepted: false,
          ruleId,
          intentId: view.intent.id,
          reason: 'storage',
          message: syncStore.lastError ?? undefined,
        }
      }
      lastIntentId = view.intent.id
    }
    yield* publishRuleWritesFor(ruleId)
    return { accepted: true, ruleId, intentId: lastIntentId }
  })
}

/**
 * Discards the cancellable remainder of a rule change. Confirmed effects are
 * kept (a rule already created server-side, occurrences already saved); the
 * record stays visible as `partial` when only part of it landed. Cancelling
 * the whole remaining change never reverts a confirmed entity.
 */
export function discardRecurringRuleWrites(
  ruleId: string,
): Effect.Effect<RecurringRuleWriteDiscard, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    if (isReadOnlyDemoActive() || !syncStore.userId) return { discarded: true, kept: 0 }
    const views = (yield* syncStore.listIntentsEffect()).filter(
      (view) =>
        view.intent.kind === RECURRING_RULE_WRITE_KIND &&
        view.intent.ownerUserId === syncStore.userId &&
        ruleIdFromIntentId(view.intent.id) === ruleId &&
        isUnresolvedIntent(view.intent),
    )
    let kept = 0
    let reconciling = false
    for (const view of views) {
      const result = yield* syncStore.discardIntentEffect(view.intent.id)
      if (!result) {
        return {
          discarded: false,
          kept,
          message: syncStore.lastError ?? 'No se pudo descartar el cambio.',
        }
      }
      kept += result.kept
      if (!result.finalized) reconciling = true
    }
    if (reconciling) {
      return {
        discarded: false,
        kept,
        message: RECONCILING_MESSAGE,
      }
    }
    // A create that never reached the queue must disappear from the optimistic
    // projection; a confirmed entity is never reverted.
    for (const view of views) {
      const stored = decodeRequest(view.intent.payload)
      if (!stored || stored.action !== 'create') continue
      const ruleStep = stepOf(view, RULE_STEP)
      if (ruleStep?.state === 'confirmed') continue
      projectDiscardOfCreate(stored.rule.id, stored.pendings)
    }
    return { discarded: true, kept }
  })
}

/** The unresolved writes of one rule (or of every rule), as the status surface needs. */
export function recurringRuleWriteStatuses(
  ruleId?: string,
): Effect.Effect<RecurringRuleWriteStatus[], IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    if (isReadOnlyDemoActive() || !syncStore.userId) return []
    return (yield* syncStore.listIntentsEffect())
      .filter(
        (view) =>
          view.intent.kind === RECURRING_RULE_WRITE_KIND &&
          view.intent.ownerUserId === syncStore.userId &&
          (ruleId === undefined || ruleIdFromIntentId(view.intent.id) === ruleId),
      )
      .map((view) => {
        const stored = decodeRequest(view.intent.payload)
        return {
          ruleId: ruleIdFromIntentId(view.intent.id) ?? '',
          intentId: view.intent.id,
          action: stored?.action ?? 'update',
          state: view.intent.state,
          waitingFor: view.intent.waitingFor,
          failure: view.intent.failure,
          discarded: view.intent.state === 'discarded',
          steps: view.steps.map((step) => ({ step: step.step, state: step.state })),
        }
      })
  })
}

// -- steps --------------------------------------------------------------------

function stepsOf(request: RecurringRuleWriteRequest): string[] {
  const steps: string[] = []
  if (request.action !== 'refresh') steps.push(RULE_STEP)
  for (const pending of request.pendings) steps.push(pendingStep(pending.id))
  if (request.calendar && calendarChanged(request.rule, request.calendar)) steps.push(CALENDAR_STEP)
  return steps
}

const pendingStep = (pendingId: string): string => `${PENDING_STEP_PREFIX}${pendingId}`

/** Whether two readings of a rule disagree on its calendar: last execution or next occurrence. */
export function calendarChanged(rule: RecurringRule, calendar: RecurringRule): boolean {
  return (
    rule.lastExecutionDate !== calendar.lastExecutionDate ||
    rule.nextOccurrenceDate !== calendar.nextOccurrenceDate
  )
}

/**
 * Publishes whatever step is ready, oldest intent first. Each publication is
 * a separate transaction (so a crash between phases is resumable), and a step
 * only becomes publishable when the one before it is durable.
 */
function publishRuleWrite(
  intentId: string,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    for (let round = 0; round < 8; round += 1) {
      const views = yield* useSyncStore().listIntentsEffect()
      const view = views.find((item) => item.intent.id === intentId)
      if (!view) return
      if (view.intent.kind !== RECURRING_RULE_WRITE_KIND) return
      if (view.intent.ownerUserId !== useSyncStore().userId) return
      if (!isUnresolvedIntent(view.intent)) return
      if (view.intent.failure || view.intent.discardRequested) return
      const stored = decodeRequest(view.intent.payload)
      if (!stored) {
        yield* useSyncStore().failIntentEffect(intentId, 'No se pudo leer el cambio guardado.')
        return
      }
      const ruleStep = stepOf(view, RULE_STEP)
      const pendingSteps = view.steps.filter((step) => step.step.startsWith(PENDING_STEP_PREFIX))
      const calendarStep = stepOf(view, CALENDAR_STEP)

      if (isSuperseded(view, views)) {
        // Its conflict arrived after the caller had read the accepted changes.
        yield* useSyncStore().completeIntentStepEffect(intentId, RULE_STEP)
        continue
      }
      if (ruleStep?.state === 'pending') {
        const outcome = yield* publishRuleStep(intentId, stored)
        if (yield* settleOutcome(intentId, outcome)) continue
        return
      }
      if (ruleStep && !isDurableStep(ruleStep)) return

      const nextPending = pendingSteps.find((step) => step.state === 'pending')
      if (nextPending) {
        const outcome = yield* publishPendingStep(
          intentId,
          stored,
          nextPending.step.slice(PENDING_STEP_PREFIX.length),
        )
        if (yield* settleOutcome(intentId, outcome)) {
          yield* projectFromIntent(intentId)
          continue
        }
        return
      }
      if (pendingSteps.some((step) => !isDurableStep(step))) return

      if (calendarStep?.state === 'pending') {
        const outcome = yield* publishCalendarStep(intentId, stored)
        if (yield* settleOutcome(intentId, outcome)) {
          yield* projectFromIntent(intentId)
          continue
        }
        return
      }

      yield* projectFromIntent(intentId)
      return
    }
  })
}

/** Returns true when the publisher may go on to the next step. */
function settleOutcome(
  intentId: string,
  outcome: PublicationOutcome,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (outcome === 'blocked') {
      yield* useSyncStore().markIntentWaitingEffect(intentId, 'private-configuration')
    }
    // 'skipped': another tab advanced this step first, so the record is re-read
    // instead of publishing a second command for the same effect.
    return outcome !== 'blocked' && outcome !== 'failed'
  })
}

function publishRuleStep(
  intentId: string,
  stored: StoredRuleWrite,
): Effect.Effect<PublicationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (stored.action === 'refresh') return 'completed'
    if (stored.action === 'remove') return yield* publishRuleRemoval(intentId, stored)
    if (stored.action === 'create') {
      const data = yield* buildRuleData(stored)
      if (!data) return 'blocked'
      return yield* publishCommands(intentId, [
        {
          step: RULE_STEP,
          command: {
            action: 'create',
            entityType: 'recurringRule',
            data: { ...data, id: stored.rule.id },
          },
        },
      ])
    }
    const target = yield* resolveRuleTarget(stored.rule.id, stored.rule.version)
    if (!target) return (yield* discardIfRuleGone(intentId, stored)) ? 'completed' : 'blocked'
    const fields = withoutLaterFields(intentId, stored, yield* useSyncStore().listIntentsEffect())
    const patch = yield* rulePatch(fields, stored.currency)
    if (Object.keys(patch).length === 0) {
      yield* useSyncStore().completeIntentStepEffect(intentId, RULE_STEP)
      return 'completed'
    }
    return yield* publishCommands(intentId, [
      {
        step: RULE_STEP,
        command: {
          action: 'update',
          entityType: 'recurringRule',
          entityId: target.entityId,
          baseVersion: target.version,
          patch,
        },
      },
    ])
  })
}

/**
 * A removal addresses the confirmed row. If the rule never synced, the queued
 * create is cancelled instead (the entity never existed server-side), and if
 * the create is already in flight the removal waits for its acknowledgement:
 * a `remove` addressed at a row that does not exist yet would be `not_found`.
 */
function publishRuleRemoval(
  intentId: string,
  stored: StoredRuleWrite,
): Effect.Effect<PublicationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    // The seen version (accepted with the removal, or the confirmed row's): a
    // still-queued create is cancelled below instead of addressed.
    const seenVersion = latestRuleVersion(stored.rule.id, stored.rule.version)
    if (typeof seenVersion === 'number') {
      return yield* publishCommands(intentId, [
        {
          step: RULE_STEP,
          command: {
            action: 'remove',
            entityType: 'recurringRule',
            entityId: stored.rule.id,
            baseVersion: seenVersion,
          },
        },
      ])
    }
    const queued = yield* syncStore.peekPendingCreateEffect(
      'recurringRule',
      (data) => data.id === stored.rule.id,
    )
    if (queued) {
      const cancelled = yield* syncStore.cancelPendingCreateEffect(
        'recurringRule',
        (data) => data.id === stored.rule.id,
      )
      if (!cancelled) return 'blocked'
      yield* syncStore.completeIntentStepEffect(intentId, RULE_STEP)
      return 'completed'
    }
    if (!ruleInState(stored.rule.id)) {
      yield* syncStore.completeIntentStepEffect(intentId, RULE_STEP)
      return 'completed'
    }
    return 'blocked'
  })
}

function publishPendingStep(
  intentId: string,
  stored: StoredRuleWrite,
  pendingId: string,
): Effect.Effect<PublicationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const pending = stored.pendings.find((item) => item.id === pendingId)
    if (!pending) {
      yield* useSyncStore().cancelIntentStepEffect(intentId, pendingStep(pendingId))
      return 'completed'
    }
    const step = pendingStep(pendingId)
    const ruleId = stored.rule.id
    yield* awaitQueuedCreate('recurringRule', ruleId)
    // This device already shows the occurrence: no command is needed for it.
    if (pendingAlreadyShown(pending)) {
      yield* useSyncStore().completeIntentStepEffect(intentId, step)
      return 'completed'
    }
    const data = yield* buildPendingData(pending, stored.currency, ruleId)
    if (!data) return 'blocked'
    return yield* publishCommands(intentId, [
      {
        step,
        command: {
          action: 'create',
          entityType: 'pendingMovement',
          data: { ...data, id: pending.id },
        },
        // The cross-tab "one pending per rule+dueDate" invariant is enforced in
        // the publication transaction itself (#493): a read before it could let
        // two tabs queue the same occurrence.
        occurrence: { ruleId, dueDate: pending.occurrenceDate },
        automatic: true,
      },
    ])
  })
}

/**
 * The calendar update stays behind every pending command by construction. A
 * still-queued rule create is addressed by its client id with `baseVersion: 0`
 * (ADR 0003 rebases it over the server's version on conflict); a confirmed
 * rule is addressed by its cached row and version.
 */
function publishCalendarStep(
  intentId: string,
  stored: StoredRuleWrite,
): Effect.Effect<PublicationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (!stored.calendar) {
      yield* useSyncStore().completeIntentStepEffect(intentId, CALENDAR_STEP)
      return 'completed'
    }
    // Without the rule its own create left, only the server can tell that it was taken away since.
    const target =
      (yield* resolveRuleTarget(stored.rule.id)) ??
      (stored.action === 'create'
        ? { entityId: stored.rule.id, version: CREATED_VERSION }
        : undefined)
    if (!target) return (yield* discardIfRuleGone(intentId, stored)) ? 'completed' : 'blocked'
    const patch = {
      lastExecutionDate: stored.calendar.lastExecutionDate,
      nextRunDate: stored.calendar.nextOccurrenceDate,
    }
    return yield* publishCommands(intentId, [
      {
        step: CALENDAR_STEP,
        command: {
          action: 'update',
          entityType: 'recurringRule',
          entityId: target.entityId,
          baseVersion: target.version,
          patch,
        },
        automatic: true,
      },
    ])
  })
}

function publishCommands(
  intentId: string,
  commands: IntentCommandInput[],
): Effect.Effect<PublicationOutcome, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const result = yield* useSyncStore().publishIntentCommandsEffect(intentId, commands)
    if (!result) return 'failed'
    if (result.published.length > 0) return 'published'
    // The step was already advanced (another tab) or blocked (failed/discarded).
    return 'skipped'
  })
}

/**
 * The version a rule step bases on: the one accepted with the intent, or the confirmed row's when
 * the server has moved on. After a conflict the step is rebuilt from here, and the accepted version
 * alone would conflict again forever. It is not read from the `State`, where an accepted removal
 * has already taken the rule away.
 */
function latestRuleVersion(ruleId: string, acceptedVersion?: number): number | undefined {
  const confirmed = useSyncStore().confirmedRuleVersion(ruleId)
  if (acceptedVersion === undefined || confirmed === undefined) return acceptedVersion ?? confirmed
  return Math.max(acceptedVersion, confirmed)
}

/**
 * The target of a rule update: its id, with the version to base on
 * (`latestRuleVersion`; the calendar step, published after the rule
 * step confirmed, bases on the row as the rule step left it). A rule whose
 * create is still queued has no version yet: its client id is the row's
 * primary key (ADR 0001) and the outbox is FIFO, so an update addressed at
 * it with base 0 only reaches the server after the create, and a stale
 * baseVersion is a conflict the sync store rebases (ADR 0003).
 */
function resolveRuleTarget(
  ruleId: string,
  acceptedVersion?: number,
): Effect.Effect<
  { entityId: string; version: number } | null,
  IntentionError,
  ClientRuntimeServices
> {
  return Effect.gen(function* () {
    const version = latestRuleVersion(ruleId, acceptedVersion)
    if (version !== undefined) return { entityId: ruleId, version }
    const queued = yield* useSyncStore().peekPendingCreateEffect(
      'recurringRule',
      (data) => data.id === ruleId,
    )
    return queued ? { entityId: ruleId, version: 0 } : null
  })
}

/**
 * An update/refresh intent whose rule no longer exists anywhere (removed from
 * the projection, no queued create and no confirmed row) has nothing left to
 * do; its remaining steps are cancelled instead of waiting forever.
 */
function discardIfRuleGone(
  intentId: string,
  stored: StoredRuleWrite,
): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (stored.action === 'create' || stored.action === 'remove') return false
    if (ruleInState(stored.rule.id)) return false
    const queued = yield* useSyncStore().peekPendingCreateEffect(
      'recurringRule',
      (data) => data.id === stored.rule.id,
    )
    if (queued) return false
    yield* useSyncStore().abandonIntentEffect(intentId, lostWrite(stored, null))
    return true
  })
}

/**
 * The rule command the acceptance publishes in its own transaction. A create
 * carries the client id; an edit of a still-queued create is addressed at the
 * same id with `baseVersion: 0` (FIFO puts the create first and ADR 0003
 * rebases the stale version); a confirmed rule is addressed at its cached row.
 */
function buildRuleStepCommand(
  request: RecurringRuleWriteRequest,
  currency: string,
): Effect.Effect<OutboxCommandInput | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (request.action === 'refresh' || request.action === 'remove') return null
    if (request.action === 'create') {
      const data = yield* buildRuleData({
        action: request.action,
        rule: request.rule,
        pendings: [...request.pendings],
        calendar: request.calendar,
        currency,
      })
      if (!data) return null
      return {
        action: 'create',
        entityType: 'recurringRule',
        data: { ...data, id: request.rule.id },
      }
    }
    const target = yield* resolveRuleTarget(request.rule.id, request.rule.version)
    if (!target) return null
    return {
      action: 'update',
      entityType: 'recurringRule',
      entityId: target.entityId,
      baseVersion: target.version,
      patch: yield* rulePatch(writtenFields(request), currency),
    }
  })
}

/** A pause or a resume; a failed or discarded one does not count. */
const isLiveToggle = ({ intent }: DurableIntentView): boolean =>
  intent.kind === RECURRING_RULE_WRITE_KIND &&
  intent.payload.action === 'update' &&
  !intent.failure &&
  !intent.discardRequested

/** A toggle still to be sent, or sent again after a conflict, when a later one of its rule exists. */
function isSuperseded(view: DurableIntentView, views: readonly DurableIntentView[]): boolean {
  return (
    isLiveToggle(view) &&
    stepOf(view, RULE_STEP)?.state === 'pending' &&
    views.some(
      (later) =>
        isLiveToggle(later) &&
        later.intent.payload.ruleId === view.intent.payload.ruleId &&
        later.intent.createdAt > view.intent.createdAt,
    )
  )
}

/**
 * What a toggle changes: resuming also moves the calendar. The rest
 * of the rule, which another device may have edited since, is not sent back.
 */
function toggledFields(
  rule: RecurringRule,
): Pick<RecurringRule, 'active'> &
  Partial<Pick<RecurringRule, 'lastExecutionDate' | 'nextOccurrenceDate'>> {
  if (!rule.active) return { active: false }
  return {
    active: true,
    lastExecutionDate: rule.lastExecutionDate,
    nextOccurrenceDate: rule.nextOccurrenceDate,
  }
}

/** What a toggle or an edit writes in its rule. */
function writtenFields(
  write: Pick<StoredRuleWrite, 'action' | 'rule' | 'changes'>,
): RecurringRuleChanges {
  return write.action === 'edit' ? (write.changes ?? {}) : toggledFields(write.rule)
}

/**
 * What is left to send of a toggle or an edit. A conflict puts it back behind later ones of its
 * rule, already sent: what those also wrote stands.
 */
function withoutLaterFields(
  intentId: string,
  stored: StoredRuleWrite,
  views: readonly DurableIntentView[],
): RecurringRuleChanges {
  const own = views.find((view) => view.intent.id === intentId)
  const later = new Set(
    views.flatMap(({ intent }) => {
      if (!own || intent.kind !== RECURRING_RULE_WRITE_KIND) return []
      if (intent.payload.ruleId !== stored.rule.id || intent.createdAt <= own.intent.createdAt) {
        return []
      }
      if (intent.failure || intent.discardRequested) return []
      const write = decodeRequest(intent.payload)
      return write && (write.action === 'edit' || write.action === 'update')
        ? Object.keys(writtenFields(write))
        : []
    }),
  )
  return Object.fromEntries(
    Object.entries(writtenFields(stored)).filter(([field]) => !later.has(field)),
  )
}

/** The fields of a rule as the server names them, once what they refer to is queued. */
function rulePatch(
  fields: RecurringRuleChanges,
  currency: string,
): Effect.Effect<Record<string, unknown>, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const { active, description, nextOccurrenceDate, ...rest } = fields
    if (rest.accountId) yield* awaitQueuedCreate('account', rest.accountId)
    if (rest.destinationAccountId) yield* awaitQueuedCreate('account', rest.destinationAccountId)
    if (rest.categoryId) yield* awaitQueuedCreate('category', rest.categoryId)
    return {
      ...rest,
      ...(rest.amount === undefined ? {} : { currency }),
      ...(description === undefined ? {} : { name: description }),
      ...(nextOccurrenceDate === undefined ? {} : { nextRunDate: nextOccurrenceDate }),
      ...(active === undefined ? {} : { status: active ? 'active' : 'paused' }),
    }
  })
}

function buildRuleData(
  stored: StoredRuleWrite,
): Effect.Effect<Record<string, unknown> | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const rule = stored.rule
    const accountId = rule.accountId
    if (!accountId) return null
    yield* awaitQueuedCreate('account', accountId)
    const destinationAccountId = yield* resolveDestination(rule)
    if (destinationAccountId === undefined) return null
    const categoryId = rule.categoryId
    if (!categoryId) return null
    yield* awaitQueuedCreate('category', categoryId)
    if (isTrade(rule.type)) yield* awaitInstrumentTracking(rule.instrumentId)
    return {
      name: rule.description,
      type: rule.type,
      accountId,
      destinationAccountId,
      categoryId,
      amount: rule.amount,
      currency: stored.currency,
      frequency: rule.frequency,
      interval: rule.interval,
      startDate: rule.startDate,
      endDate: rule.endDate,
      lastExecutionDate: rule.lastExecutionDate,
      nextRunDate: rule.nextOccurrenceDate,
      ...operationData(rule),
      status: rule.active ? 'active' : 'paused',
    }
  })
}

function buildPendingData(
  pending: PendingMovement,
  currency: string,
  recurringRuleId: string,
): Effect.Effect<Record<string, unknown> | null, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const accountId = pending.accountId
    if (!accountId) return null
    yield* awaitQueuedCreate('account', accountId)
    const destinationAccountId = yield* resolveDestination(pending)
    // An old one may lack it, or its category, and it can still be skipped or dismissed.
    const discarded = pending.status === 'skipped' || pending.status === 'cancelled'
    if (destinationAccountId === undefined && !discarded) return null
    const categoryId = pending.categoryId
    if (!categoryId && !discarded) return null
    if (categoryId) yield* awaitQueuedCreate('category', categoryId)
    if (isTrade(pending.type)) yield* awaitInstrumentTracking(pending.instrumentId)
    // The linked transaction travels by its own id (#624).
    const transactionId = pending.transactionId ?? null
    return {
      recurringRuleId,
      accountId,
      destinationAccountId: destinationAccountId ?? null,
      categoryId,
      amount: pending.amount,
      currency,
      dueDate: pending.occurrenceDate,
      accountingMonth:
        pending.accountingMonth !== undefined
          ? (distinctAccountingMonth(pending.occurrenceDate, pending.accountingMonth) ?? null)
          : null,
      type: pending.type,
      description: pending.description,
      ...operationData(pending),
      transactionId,
      status: pending.status,
    }
  })
}

/**
 * The server id of the template's destination (ADR-0012): a saving's cash
 * account or an investment's investment account. `null` when the type
 * carries no destination; `undefined` when the required destination is
 * missing or cannot be resolved yet, so the caller skips the command and
 * waits instead of publishing a template the server would reject.
 */
function resolveDestination(template: {
  type: TransactionType
  destinationAccountId?: string
}): Effect.Effect<string | null | undefined, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (!carriesDestination(template.type)) return null
    if (!template.destinationAccountId) return undefined
    yield* awaitQueuedCreate('account', template.destinationAccountId)
    return template.destinationAccountId
  })
}

// -- projection ----------------------------------------------------------------

/** Puts what a write says of its rule in place of `existing`, and returns it. */
function writeInto(
  rules: RecurringRule[],
  existing: RecurringRule,
  write: Pick<StoredRuleWrite, 'action' | 'rule' | 'changes'>,
): RecurringRule {
  const written =
    write.action === 'create'
      ? { ...existing, ...write.rule }
      : withRuleChanges(existing, writtenFields(write))
  rules[rules.indexOf(existing)] = written
  return written
}

function projectWrite(request: RecurringRuleWriteRequest): void {
  useFinancialStateStore().commitState((draft) => {
    const existing = draft.recurringRules.find((rule) => rule.id === request.rule.id)
    if (existing) {
      if (request.action !== 'refresh') writeInto(draft.recurringRules, existing, request)
    } else if (request.action === 'create') {
      draft.recurringRules.push({ ...request.rule })
    }
    for (const pending of request.pendings) addPending(draft, pending)
  })
}

function projectFromIntent(
  intentId: string,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const view = (yield* syncStore.listIntentsEffect()).find((item) => item.intent.id === intentId)
    if (!view || view.intent.kind !== RECURRING_RULE_WRITE_KIND) return
    const stored = decodeRequest(view.intent.payload)
    if (!stored) return
    const ruleStep = stepOf(view, RULE_STEP)
    const calendarStep = stepOf(view, CALENDAR_STEP)
    useFinancialStateStore().commitState((draft) => {
      if (stored.action === 'remove') {
        applyRemoval(draft, stored.rule.id)
        return
      }
      const existing = draft.recurringRules.find((rule) => rule.id === stored.rule.id)
      // A queued/confirmed rule command already carries this state (the read
      // model overlay applied it); a still-pending step exists only in the
      // intent, which is the reconstructible record of the accepted edit.
      // A toggle or an edit is always put back: an earlier write projected before it has just
      // undone it.
      if (
        existing &&
        stored.action !== 'refresh' &&
        (stored.action !== 'create' || !(ruleStep && isDurableStep(ruleStep)))
      ) {
        // The edit is the user's; the version is the server's, and never goes back.
        writeInto(draft.recurringRules, existing, stored).version = latestRuleVersion(
          stored.rule.id,
          stored.rule.version,
        )
      }
      // A confirmed occurrence is the read model's from then on, which also knows if it was
      // removed with its rule; a cancelled one no longer exists.
      for (const pending of stored.pendings) {
        const state = stepOf(view, pendingStep(pending.id))?.state
        if (state !== 'confirmed' && state !== 'cancelled') addPending(draft, pending)
      }
      const calendar = calendarStep && isDurableStep(calendarStep) ? stored.calendar : null
      const current = draft.recurringRules.find((rule) => rule.id === stored.rule.id)
      if (calendar && current) {
        current.lastExecutionDate = calendar.lastExecutionDate
        current.nextOccurrenceDate = calendar.nextOccurrenceDate
      }
    })
  })
}

function applyCalendar(request: RecurringRuleWriteRequest): void {
  useFinancialStateStore().commitState((draft) => {
    const rule = draft.recurringRules.find((item) => item.id === request.rule.id)
    if (!rule) return
    rule.lastExecutionDate = request.calendar!.lastExecutionDate
    rule.nextOccurrenceDate = request.calendar!.nextOccurrenceDate
  })
}

function applyRemoval(
  draft: { recurringRules: RecurringRule[]; pendingMovements: PendingMovement[] },
  ruleId: string,
): void {
  draft.recurringRules = draft.recurringRules.filter((rule) => rule.id !== ruleId)
  // #656: fulfilled occurrences are history and survive the rule; only the
  // still-open/unfulfilled occurrences disappear with it.
  draft.pendingMovements = draft.pendingMovements.filter(
    (pending) => pending.ruleId !== ruleId || pending.status === 'confirmed',
  )
}

function projectPending(pending: PendingMovement): void {
  useFinancialStateStore().commitState((draft) => {
    const current = draft.pendingMovements.find((item) => item.id === pending.id)
    if (current) Object.assign(current, pending)
  })
}

function projectRemoval(ruleId: string): void {
  useFinancialStateStore().commitState((draft) => applyRemoval(draft, ruleId))
}

function projectDiscardOfCreate(ruleId: string, pendings: readonly PendingMovement[]): void {
  const pendingIds = new Set(pendings.map((pending) => pending.id))
  useFinancialStateStore().commitState((draft) => {
    draft.recurringRules = draft.recurringRules.filter((rule) => rule.id !== ruleId)
    draft.pendingMovements = draft.pendingMovements.filter(
      (pending) => pending.ruleId !== ruleId || !pendingIds.has(pending.id),
    )
  })
}

/**
 * Adds one accepted occurrence unless the same identity is already shown. Two
 * tabs that generated the same occurrence agree on its `occurrenceKey`, so
 * the projection never turns two ids into two occurrences.
 */
function addPending(
  draft: { pendingMovements: PendingMovement[] },
  pending: PendingMovement,
): void {
  if (draft.pendingMovements.some((item) => item.id === pending.id)) return
  if (draft.pendingMovements.some((item) => item.occurrenceKey === pending.occurrenceKey)) return
  draft.pendingMovements.push({ ...pending })
}

function pendingAlreadyShown(pending: PendingMovement): boolean {
  return useFinancialStateStore().state.pendingMovements.some(
    (item) => item.id !== pending.id && item.occurrenceKey === pending.occurrenceKey,
  )
}

function ruleInState(ruleId: string): boolean {
  return useFinancialStateStore().state.recurringRules.some((rule) => rule.id === ruleId)
}

// -- persistence --------------------------------------------------------------

function encodeRequest(request: RecurringRuleWriteRequest, currency: string): IntentPayload {
  const stored: StoredRuleWrite = {
    action: request.action,
    rule: request.rule,
    pendings: [...request.pendings],
    calendar: request.calendar,
    ...(request.changes ? { changes: request.changes } : {}),
    currency,
  }
  return {
    ruleId: request.rule.id,
    action: request.action,
    data: JSON.stringify(stored),
  }
}

function decodeRequest(payload: IntentPayload): StoredRuleWrite | null {
  const raw = payload.data
  if (typeof raw !== 'string' || !raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredRuleWrite> | null
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.action !== 'string' || !isAction(parsed.action)) return null
    if (!isRule(parsed.rule)) return null
    const pendings = Array.isArray(parsed.pendings) ? parsed.pendings.filter(isPending) : []
    return {
      action: parsed.action,
      rule: parsed.rule,
      pendings,
      calendar: isRule(parsed.calendar) ? parsed.calendar : null,
      ...(parsed.changes ? { changes: parsed.changes } : {}),
      currency: typeof parsed.currency === 'string' && parsed.currency ? parsed.currency : 'EUR',
    }
  } catch {
    return null
  }
}

function isAction(value: string): value is RecurringRuleWriteAction {
  return ['create', 'update', 'edit', 'remove', 'refresh'].includes(value)
}

function isRule(value: unknown): value is RecurringRule {
  if (!value || typeof value !== 'object') return false
  const rule = value as Partial<RecurringRule>
  return typeof rule.id === 'string' && rule.id.length > 0 && typeof rule.type === 'string'
}

function isPending(value: unknown): value is PendingMovement {
  if (!value || typeof value !== 'object') return false
  const pending = value as Partial<PendingMovement>
  return (
    typeof pending.id === 'string' &&
    pending.id.length > 0 &&
    typeof pending.occurrenceDate === 'string' &&
    typeof pending.occurrenceKey === 'string' &&
    typeof pending.ruleId === 'string'
  )
}

/** Every step landed or was cancelled. */
const isSettled = (view: DurableIntentView): boolean =>
  view.steps.every((step) => step.state === 'confirmed' || step.state === 'cancelled')

/**
 * Forgets the confirmed changes of a rule once none of its other changes is
 * under way: until then, a later toggle tells an earlier one that it was
 * superseded. A confirmed create cannot be duplicated by repeating it (the
 * client id is the row's primary key).
 */
function pruneSettledRuleWrites(): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const syncStore = useSyncStore()
    const views = (yield* syncStore.listIntentsEffect()).filter(
      (view) =>
        view.intent.kind === RECURRING_RULE_WRITE_KIND &&
        view.intent.ownerUserId === syncStore.userId,
    )
    const underWay = new Set(
      views.filter((view) => !isSettled(view)).map((view) => ruleIdFromIntentId(view.intent.id)),
    )
    for (const { intent } of views) {
      if (intent.state !== 'confirmed' || underWay.has(ruleIdFromIntentId(intent.id))) continue
      yield* syncStore.deleteIntentEffect(intent.id)
    }
  })
}
