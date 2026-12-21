/**
 * Provider adapter contract (#660).
 *
 * An adapter owns everything provider-specific: credentials/settings shape,
 * signing, endpoint, pagination, rate limits and contract parsing. It returns
 * normalized external records with stable identities and declared
 * compatibility; the common engine owns connections, leases, cursors,
 * previews, resolutions, persistence, attempts and audit.
 *
 * This module is provider-agnostic: it never names or imports a concrete
 * provider.
 */

import { Effect } from 'effect'
import type { Database, DatabaseError } from '../../../db/database'
import type { ProviderOperationCompatibility, ProviderOperationSide } from '../../integration-types'
import type { Http } from '../http'
import type { IntegrationAdapterError, IntegrationInputError } from './errors'

/** Services an adapter may use; the engine always runs with both available. */
export type IntegrationServices = Http | Database

export interface ProviderAccount {
  id: string
  name?: string
  kind: string
  currency: string
  isArchived: boolean
}

export interface ProviderNormalizedFields {
  /** UTC instant of the external operation, ISO-8601. */
  executedAt: string
  timeZone: string
  side: ProviderOperationSide
  symbol: string
  /** Resolved catalog instrument, when the adapter already knows it. */
  instrumentId?: string | null
  quantity: string
  unitPrice: string
  fee: string
  /** Cash amount of the operation, positive in its currency. */
  amount: string
  currency: string
}

export interface CompatibleExternalRecord extends ProviderNormalizedFields {
  externalId: string
  compatibility: 'compatible'
  compatibilityReason?: null
}

export interface PendingReviewExternalRecord extends ProviderNormalizedFields {
  externalId: string
  compatibility: 'pending_review'
  compatibilityReason: string
}

export interface IncompatibleExternalRecord {
  externalId: string
  executedAt: string | null
  compatibility: 'incompatible'
  compatibilityReason: string
}

/**
 * Normalized external record. `compatibility` is declared by the adapter:
 * incompatible records keep only identity, instant and reason, never a raw
 * provider payload.
 */
export type NormalizedExternalRecord =
  CompatibleExternalRecord | PendingReviewExternalRecord | IncompatibleExternalRecord

export interface ProviderRangeInput<Credentials, Settings> {
  credentials: Credentials
  settings: Settings
  from: number
  to: number
  /** Stored cursor (ISO instant) sent for providers that accept one. */
  cursor: string | null
}

export interface ProviderRangeResult {
  records: readonly NormalizedExternalRecord[]
  /** Optional provider checkpoint; when omitted the engine uses the greatest instant. */
  nextCursor?: string | null
}

/** Explicit capabilities the engine relies on without provider conditionals. */
export interface ProviderAdapterCapabilities {
  /** Milliseconds re-read before the stored cursor to catch remote corrections. */
  overlapMs: number
  /** Each record declares its compatibility and reason. */
  compatibility: 'per-record'
  /** `resolve` can turn a symbol/record into a catalog instrument. */
  resolvesInstrument: boolean
  /** `resolve` can resolve provider-specific mappings. */
  resolvesMappings: boolean
}

export interface ProviderResolution {
  instrumentId?: string | null
  mapping?: Readonly<Record<string, string>>
}

export interface ValidateCredentialsInput<Credentials, Settings> {
  credentials: Credentials
  settings: Settings
  account: ProviderAccount
  now: number
}

export interface ResolveInput<Settings> {
  record: NormalizedExternalRecord
  settings: Settings
  userId: string
  accountId: string | null
}

/** Visible provider identity the registry/UI reads without provider branches. */
export interface ProviderPresentation {
  name: string
  initials: string
  description: string
  action: string
}

export interface ProviderAdapter<Credentials = unknown, Settings = unknown> {
  readonly id: string
  readonly presentation?: ProviderPresentation
  readonly capabilities: ProviderAdapterCapabilities
  /** Parses and validates provider-defined connection settings. */
  parseSettings(input: unknown): Effect.Effect<Settings, IntegrationInputError>
  /** Parses the decrypted credential secret; errors never echo its content. */
  parseCredentials(secret: string): Effect.Effect<Credentials, IntegrationInputError>
  /** Optional provider-specific account constraint (currency, kind...). */
  validateAccount?(input: {
    account: ProviderAccount
    settings: Settings
  }): Effect.Effect<void, IntegrationInputError>
  /** Validates credentials against the provider before they are persisted. */
  validateCredentials(
    input: ValidateCredentialsInput<Credentials, Settings>,
  ): Effect.Effect<void, IntegrationAdapterError | DatabaseError, IntegrationServices>
  /** First instant of the configured range when there is no cursor yet. */
  initialFrom(settings: Settings, now: number): number
  /**
   * Fetches normalized records for a closed range `[from, to]`. Stable
   * `externalId` is required; compatible records carry every canonical field.
   */
  fetchRange(
    input: ProviderRangeInput<Credentials, Settings>,
  ): Effect.Effect<
    ProviderRangeResult,
    IntegrationAdapterError | DatabaseError,
    IntegrationServices
  >
  /** Optional instrument or mapping resolution for a normalized record. */
  resolve?(
    input: ResolveInput<Settings>,
  ): Effect.Effect<
    ProviderResolution | null,
    IntegrationAdapterError | DatabaseError,
    IntegrationServices
  >
  /** Whether a settings change invalidates the stored cursor before the next range. */
  shouldResetCursor?(previous: Settings, next: Settings): boolean
}

export type AnyProviderAdapter = ProviderAdapter<unknown, unknown>

/** Erases adapter generics at the registry boundary without losing method contracts. */
export function eraseProviderAdapter<Credentials, Settings>(
  adapter: ProviderAdapter<Credentials, Settings>,
): AnyProviderAdapter {
  return {
    id: adapter.id,
    ...(adapter.presentation ? { presentation: adapter.presentation } : {}),
    capabilities: adapter.capabilities,
    parseSettings: (input) => adapter.parseSettings(input),
    parseCredentials: (secret) => adapter.parseCredentials(secret),
    ...(adapter.validateAccount
      ? {
          validateAccount: (input: { account: ProviderAccount; settings: unknown }) =>
            adapter.validateAccount!({
              account: input.account,
              settings: input.settings as Settings,
            }),
        }
      : {}),
    validateCredentials: (input) =>
      adapter.validateCredentials({
        ...input,
        credentials: input.credentials as Credentials,
        settings: input.settings as Settings,
      }),
    initialFrom: (settings, now) => adapter.initialFrom(settings as Settings, now),
    fetchRange: (input) =>
      adapter.fetchRange({
        ...input,
        credentials: input.credentials as Credentials,
        settings: input.settings as Settings,
      }),
    ...(adapter.resolve
      ? {
          resolve: (input: ResolveInput<unknown>) =>
            adapter.resolve!({
              ...input,
              settings: input.settings as Settings,
            }),
        }
      : {}),
    ...(adapter.shouldResetCursor
      ? {
          shouldResetCursor: (previous: unknown, next: unknown) =>
            adapter.shouldResetCursor!(previous as Settings, next as Settings),
        }
      : {}),
  }
}

export type { ProviderOperationCompatibility }
