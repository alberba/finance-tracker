/**
 * Generic, provider-agnostic integration vocabulary (#659).
 *
 * A provider is data, never a type or literal in this module: adapters
 * translate their payload into these canonical records and the rest of the
 * app only reads them. Decimal canonical values are normalized decimal strings
 * (plain notation, no exponent), matching the #505 storage strategy.
 */

import type { ReconciliationProposal } from '../domain/reconciliation/types'

/** Outcome of the last connection attempt; adapters map their errors to these. */
export const INTEGRATION_SYNC_STATUSES = ['success', 'warning', 'failed', 'attention'] as const
export type IntegrationSyncStatus = (typeof INTEGRATION_SYNC_STATUSES)[number]

/**
 * Compatibility of an external record with the app's accounting model.
 * Incompatible records are kept with a reason; ambiguous compatible records
 * wait for explicit review.
 */
export const PROVIDER_OPERATION_COMPATIBILITIES = [
  'compatible',
  'incompatible',
  'pending_review',
] as const
export type ProviderOperationCompatibility = (typeof PROVIDER_OPERATION_COMPATIBILITIES)[number]

/**
 * Role of a provenance link. `origin` means the external record is the source
 * of the movement; `mirror` is reserved for integrations (such as future
 * Stock Events support) that mirror a locally created movement.
 */
export const MOVEMENT_LINK_ROLES = ['origin', 'mirror'] as const
export type MovementLinkRole = (typeof MOVEMENT_LINK_ROLES)[number]

export type ProviderOperationSide = 'buy' | 'sell'

export interface IntegrationConnection {
  id: string
  provider: string
  accountId: string | null
  /** Provider-defined connection settings, already parsed by its adapter. */
  settings?: Record<string, unknown> | null
  /** Opaque provider cursor/checkpoint; only advances when a range is closed. */
  cursor: string | null
  lastAttemptAt: string | null
  lastAttemptStatus: IntegrationSyncStatus | null
  lastError: string | null
  lastSuccessAt: string | null
  lastCounts: Record<string, number> | null
  needsAttention: boolean
  version?: number
  createdAt?: string
  updatedAt?: string
}

export interface ProviderOperation {
  id: string
  connectionId: string
  provider: string
  externalId: string
  executedAt: string | null
  timeZone: string | null
  side: ProviderOperationSide | null
  /** Catalog instrument once resolved; a provider symbol may remain instead. */
  instrumentId: string | null
  symbol: string | null
  /** Exact canonical decimals as normalized strings. */
  quantity: string | null
  unitPrice: string | null
  fee: string | null
  amount: string | null
  currency: string | null
  compatibility: ProviderOperationCompatibility
  compatibilityReason: string | null
  version?: number
  createdAt?: string
  updatedAt?: string
}

/**
 * Resolved state of an active connection as the connections UI consumes it:
 * the generic connection row plus its incompatible records as skipped entries.
 */
export interface IntegrationConnectionState extends IntegrationConnection {
  /** The first import completed: later runs synchronize incrementally. */
  imported: boolean
  skipped: ProviderOperation[]
}

export interface MovementLink {
  id: string
  provider: string
  connectionId: string
  providerOperationId: string
  /** A movement has at most one external record (1:1). */
  transactionId: string
  role: MovementLinkRole
  reason: string | null
  confidence: string | null
  linkedAt: string
  version?: number
  createdAt?: string
  updatedAt?: string
}

export interface IntegrationSyncCounts {
  created: number
  updated: number
  unchanged: number
  skipped: number
}

export type IntegrationPreviewSuggestion =
  'linked' | 'link_occurrence' | 'create' | 'review' | 'incompatible'

export type IntegrationPreviewProposal = ReconciliationProposal

export interface IntegrationPreviewCandidate {
  id: string
  description: string
  date: string
  /** Explicit candidates only: a manual Movement or a recurring occurrence (#663). */
  kind?: 'manualMovement' | 'recurringOccurrence'
  /** Planned amount of a recurring occurrence or amount of a manual Movement. */
  amount?: number | null
  /** Rule of a recurring occurrence candidate, when known. */
  ruleId?: string | null
  /** Currency of the candidate amount. */
  currency?: string | null
}

/** One normalized external record shown by a preview before it is ingested. */
export interface IntegrationPreviewOperation {
  externalId: string
  executedAt: string | null
  timeZone: string | null
  side: ProviderOperationSide | null
  instrumentId: string | null
  symbol: string | null
  quantity: string | null
  unitPrice: string | null
  fee: string | null
  amount: string | null
  currency: string | null
  compatibility: ProviderOperationCompatibility
  compatibilityReason: string | null
  candidates: IntegrationPreviewCandidate[]
  alreadyImported: boolean
  /** Common reconciliation policy suggestion for this record (#663). */
  suggestion?: IntegrationPreviewSuggestion
  /** Every common matcher proposal, including automatic occurrences (#663). */
  proposals?: IntegrationPreviewProposal[]
  /** Why the common policy leaves the operation in review (#663). */
  reviewReason?: string | null
  /** True when the common policy requires an explicit resolution (#663). */
  requiresResolution?: boolean
}

/** A saved preview with its own identity and connection version. */
export interface IntegrationPreview {
  id: string
  connectionId: string
  connectionVersion: number
  provider: string
  accountId: string | null
  from: number
  to: number
  operations: IntegrationPreviewOperation[]
}

/**
 * Explicit resolution sent when confirming a preview. `transactionId: null`
 * creates a new Movement; a transaction id links a manual Movement; an
 * occurrence id links (and fulfils) a recurring occurrence candidate (#663).
 */
export interface IntegrationDuplicateResolution {
  externalId: string
  transactionId?: string | null
  occurrenceId?: string | null
}

/** The Movement an external record in review is already linked to. */
export interface ReconciliationLinkedMovement {
  transactionId: string
  description: string | null
  date: string
  amount: number
  currency: string
}

/** One external record waiting for an explicit reconciliation decision (#664). */
export interface ReconciliationReview {
  operation: ProviderOperation
  reason: string | null
  proposals: ReconciliationProposal[]
  /** Set when the record is already linked: the only decision left is keeping it. */
  linkedMovement: ReconciliationLinkedMovement | null
}

/** Explicit resolution of an external record in review (#664). */
export type ReconciliationReviewDecision =
  | { kind: 'create' }
  | { kind: 'linkOccurrence'; occurrenceId: string }
  | { kind: 'linkMovement'; transactionId: string }

/** Outcome of resolving one record from the review inbox (#664). */
export interface ReconciliationResolutionResult {
  outcome: 'linked' | 'created' | 'review' | 'incompatible'
  operationId: string
  transactionId: string | null
  occurrenceId: string | null
  reason: string | null
}

/**
 * Generic provenance attached by the read projection to a movement: provider
 * data comes from its movement link, and `recurring` from a confirmed
 * occurrence pointing at the movement. No provider-specific type enters it.
 */
export interface MovementProvenance {
  provider?: string
  connectionId?: string
  providerOperationId?: string
  externalId?: string
  role?: MovementLinkRole
  reason?: string | null
  confidence?: string | null
  linkedAt?: string
  compatibility?: ProviderOperationCompatibility
  recurring: boolean
}
