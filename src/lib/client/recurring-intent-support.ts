/**
 * Small protocol vocabulary shared by the two recurring write modules
 * (#492/#493): step lookup, durable-step check, payload decoding for the
 * scalar intent fields, the flattened investment operation and a nonce.
 *
 * It is deliberately not a flow executor: the financial decisions, the
 * ordering rules and the accept/retry/discard semantics stay in
 * `recurring-write.ts` (pending confirmations) and `recurring-rule-write.ts`
 * (rules, occurrences and calendar), which have different invariants.
 *
 * Boundary note (ADR-0006, #625): both modules return effects over the
 * Effect-based storage protocol (`durable-intents`/`movement-publication`/
 * `outbox`); the stores run them at their edge.
 */

import { Effect } from 'effect'

import type { InvestmentSide } from '../../scripts/types'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useSyncStore } from '../../stores/sync'
import type { IntentionError } from './command-mapping'
import type { DurableIntentView, IntentPayload, IntentProgressRecord } from './durable-intents'
import type { ClientRuntimeServices } from './runtime'

/** Message persisted when a discard finds an in-flight request to reconcile. */
export const RECONCILING_MESSAGE =
  'Se está reconciliando un envío en curso; inténtalo de nuevo en unos segundos.'

export function stepOf(view: DurableIntentView, step: string): IntentProgressRecord | undefined {
  return view.steps.find((item) => item.step === step)
}

/** A step whose command already exists (or exists at the server) cannot be rebuilt. */
export function isDurableStep(step: IntentProgressRecord): boolean {
  return step.state === 'queued' || step.state === 'sending' || step.state === 'confirmed'
}

export function payloadText(payload: IntentPayload, key: string): string | null {
  const value = payload[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function payloadNumber(payload: IntentPayload, key: string): number | null {
  const value = payload[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** The operation of an investment template, flattened as the commands expect. */
export function operationData(template: {
  instrumentId?: string
  side?: InvestmentSide
  units?: number
  unitPrice?: number
  fee?: number
  time?: string
}) {
  return {
    instrumentId: template.instrumentId ?? null,
    side: template.side ?? null,
    units: template.units ?? null,
    unitPrice: template.unitPrice ?? null,
    fee: template.fee ?? null,
    time: template.time ?? null,
  }
}

/**
 * Makes sure a locally-created instrument's tracking link is queued ahead of
 * a template command that references it (#654), like movement writes do.
 * An instrument already known to the server or missing from this State is
 * left to the server's own validation.
 */
export function awaitInstrumentTracking(
  instrumentId: string | null | undefined,
): Effect.Effect<void, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    if (!instrumentId) return
    const instrument = useFinancialStateStore().state.instruments.find(
      (item) => item.id === instrumentId,
    )
    if (!instrument) return
    yield* Effect.promise(async () => {
      const { useMarketStore } = await import('../../stores/market')
      await useMarketStore().persistInstrumentIfNeeded(instrument)
    })
  })
}

/** A change the server refused, or one discarded halfway: it does not go again by itself. */
export function needsExplicitRetry(view: DurableIntentView): boolean {
  if (view.intent.discardRequested) return false
  return (
    view.intent.failure !== null ||
    view.steps.some((step) => step.state === 'failed' || step.state === 'cancelled')
  )
}

/** Whether the server still has, or is about to get, the accounts and category of a template. */
export function hasTemplateReferences(template: {
  accountId?: string | null
  destinationAccountId?: string | null
  categoryId?: string | null
}): Effect.Effect<boolean, IntentionError, ClientRuntimeServices> {
  return Effect.gen(function* () {
    const { serverMayHaveEffect } = useSyncStore()
    return (
      (yield* serverMayHaveEffect('account', template.accountId)) &&
      (yield* serverMayHaveEffect('account', template.destinationAccountId)) &&
      (yield* serverMayHaveEffect('category', template.categoryId))
    )
  })
}

/** A unique suffix for one accepted write; a reload never mints the same one. */
export function mintNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}
