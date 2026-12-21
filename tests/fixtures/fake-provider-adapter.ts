/**
 * Fake provider adapter fixture (#665).
 *
 * Invented provider (`fake-broker`), invented credentials, settings and
 * records, with no network access. It implements the same ProviderAdapter
 * contract as Bitvavo and lives only under tests/fixtures: production code
 * never imports this module. Tests register it explicitly through
 * `registerProviderAdapter` from the public registry.
 */

import { Effect } from 'effect'
import { z } from 'zod'
import type { DatabaseError } from '../../src/db/database'
import type {
  IntegrationServices,
  NormalizedExternalRecord,
  ProviderAdapter,
  ProviderRangeInput,
  ProviderRangeResult,
  ValidateCredentialsInput,
} from '../../src/lib/server/integrations/contract'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationProviderError,
  IntegrationRateLimitError,
  type IntegrationAdapterError,
} from '../../src/lib/server/integrations/errors'

export const FAKE_PROVIDER_ID = 'fake-broker'
export const FAKE_PROVIDER_OVERLAP_MS = 2 * 86_400_000
export const FAKE_PROVIDER_TOKEN = 'fake-secret-token'

export interface FakeProviderSettings {
  startAt: number
  timeZone?: string
}

export interface FakeProviderCredentials {
  token: string
}

/** Provider-shaped failures the fake adapter translates to the common contract. */
export type SimulatedProviderFailure =
  | { kind: 'invalid_credentials'; message?: string }
  | { kind: 'rate_limit'; retryAfterMs: number; message?: string }
  | { kind: 'timeout'; message?: string }
  | { kind: 'provider'; retryable: boolean; message?: string }

/** Maps a simulated provider failure to a sanitized typed adapter error. */
export function mapSimulatedProviderFailure(
  failure: SimulatedProviderFailure,
): IntegrationAdapterError {
  switch (failure.kind) {
    case 'invalid_credentials':
      return new IntegrationCredentialError({
        message: failure.message ?? 'El proveedor falso rechazó las credenciales.',
      })
    case 'rate_limit':
      return new IntegrationRateLimitError({
        message: failure.message ?? 'El proveedor falso ha limitado las consultas.',
        retryAfterMs: failure.retryAfterMs,
      })
    case 'timeout':
      return new IntegrationProviderError({
        message: failure.message ?? 'El proveedor falso agotó el tiempo de respuesta.',
        retryable: true,
      })
    case 'provider':
      return new IntegrationProviderError({
        message: failure.message ?? 'El proveedor falso no pudo completar la operación.',
        retryable: failure.retryable,
      })
  }
}

export interface FakeProviderFetchInput {
  credentials: FakeProviderCredentials
  settings: FakeProviderSettings
  from: number
  to: number
  cursor: string | null
}

export interface FakeProviderState {
  validateCalls: number
  fetchInputs: FakeProviderFetchInput[]
  records: NormalizedExternalRecord[]
  nextCursor?: string | null
  rejectCredential: boolean
  fetchFailure: SimulatedProviderFailure | null
  resolvedInstrumentId: string | null
}

export interface FakeProviderController {
  adapter: ProviderAdapter<FakeProviderCredentials, FakeProviderSettings>
  state: FakeProviderState
  acceptedToken: string
}

function isValidTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

const settingsSchema = z
  .object({
    startAt: z.number().finite(),
    timeZone: z.string().refine(isValidTimeZone).optional(),
  })
  .strict()

const credentialSchema = z
  .object({
    token: z.string().trim().min(1).max(512),
  })
  .strict()

/**
 * Creates an isolated fake provider controller. The adapter is not registered
 * on creation: the caller registers it explicitly via the public registry.
 */
export function createFakeProviderAdapter(
  options: {
    id?: string
    acceptedToken?: string
    overlapMs?: number
    initial?: Partial<FakeProviderState>
  } = {},
): FakeProviderController {
  const acceptedToken = options.acceptedToken ?? FAKE_PROVIDER_TOKEN
  const state: FakeProviderState = {
    validateCalls: 0,
    fetchInputs: [],
    records: [],
    rejectCredential: false,
    fetchFailure: null,
    resolvedInstrumentId: null,
    ...options.initial,
  }

  const adapter: ProviderAdapter<FakeProviderCredentials, FakeProviderSettings> = {
    id: options.id ?? FAKE_PROVIDER_ID,
    capabilities: {
      overlapMs: options.overlapMs ?? FAKE_PROVIDER_OVERLAP_MS,
      compatibility: 'per-record',
      resolvesInstrument: true,
      resolvesMappings: false,
    },
    parseSettings: (input) =>
      Effect.try({
        try: () => settingsSchema.parse(input),
        catch: () =>
          new IntegrationInputError({
            message: 'Ajustes del proveedor falso inválidos.',
          }),
      }),
    parseCredentials: (secret) =>
      Effect.try({
        try: () => credentialSchema.parse(JSON.parse(secret)),
        catch: () =>
          new IntegrationInputError({
            message: 'Credenciales del proveedor falso inválidas.',
          }),
      }),
    validateAccount: ({ account }) =>
      account.currency === 'EUR' && account.kind !== 'liability' && !account.isArchived
        ? Effect.void
        : Effect.fail(
            new IntegrationInputError({
              message: 'Selecciona una cuenta EUR propia.',
            }),
          ),
    validateCredentials: (
      input: ValidateCredentialsInput<FakeProviderCredentials, FakeProviderSettings>,
    ) =>
      Effect.sync(() => {
        state.validateCalls++
      }).pipe(
        Effect.flatMap(() =>
          state.rejectCredential || input.credentials.token !== acceptedToken
            ? Effect.fail(
                mapSimulatedProviderFailure({
                  kind: 'invalid_credentials',
                  message: 'El proveedor falso rechazó las credenciales.',
                }),
              )
            : Effect.void,
        ),
      ),
    initialFrom: (settings) => settings.startAt,
    fetchRange: (
      input: ProviderRangeInput<FakeProviderCredentials, FakeProviderSettings>,
    ): Effect.Effect<
      ProviderRangeResult,
      IntegrationAdapterError | DatabaseError,
      IntegrationServices
    > =>
      Effect.suspend(() => {
        state.fetchInputs.push({
          credentials: input.credentials,
          settings: input.settings,
          from: input.from,
          to: input.to,
          cursor: input.cursor,
        })
        if (state.fetchFailure) {
          return Effect.fail(mapSimulatedProviderFailure(state.fetchFailure))
        }
        return Effect.succeed({
          records: state.records,
          ...(state.nextCursor !== undefined ? { nextCursor: state.nextCursor } : {}),
        })
      }),
    resolve: () =>
      Effect.succeed(
        state.resolvedInstrumentId ? { instrumentId: state.resolvedInstrumentId } : null,
      ),
    shouldResetCursor: (previous, next) => next.startAt < previous.startAt,
  }

  return { adapter, state, acceptedToken }
}

/** Invented normalized records with exact decimals and every compatibility kind. */
export function fakeProviderSampleRecords(): NormalizedExternalRecord[] {
  return [
    {
      externalId: 'fake-buy-1',
      executedAt: '2026-05-01T10:00:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      symbol: 'ACME',
      quantity: '0.000000000125',
      unitPrice: '43210.123456789012',
      fee: '0.000000000001',
      amount: '0.005401265432',
      currency: 'EUR',
      compatibility: 'compatible',
      compatibilityReason: null,
    },
    {
      externalId: 'fake-review-1',
      executedAt: '2026-05-02T10:00:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'sell',
      symbol: 'ACME',
      quantity: '2.000000000001',
      unitPrice: '10.123456789012',
      fee: '0.010000000001',
      amount: '20.256913578035',
      currency: 'EUR',
      compatibility: 'pending_review',
      compatibilityReason: 'El proveedor falso pide revisión para esta operación.',
    },
    {
      externalId: 'fake-unsupported-1',
      executedAt: '2026-05-03T10:00:00.000Z',
      compatibility: 'incompatible',
      compatibilityReason: 'Operación no soportada por el contrato del proveedor falso.',
    },
  ]
}

/** Minimal adapter with no optional hooks, for registry/contract edge tests. */
export const minimalFakeProviderAdapter: ProviderAdapter<{ key: string }, { since: number }> = {
  id: 'fake-minimal',
  capabilities: {
    overlapMs: 0,
    compatibility: 'per-record',
    resolvesInstrument: false,
    resolvesMappings: false,
  },
  parseSettings: () =>
    Effect.fail(new IntegrationInputError({ message: 'Ajustes mínimos inválidos.' })),
  parseCredentials: (secret) =>
    secret
      ? Effect.succeed({ key: secret })
      : Effect.fail(new IntegrationInputError({ message: 'Credenciales mínimas inválidas.' })),
  validateCredentials: () => Effect.void,
  initialFrom: (value) => value.since,
  fetchRange: () => Effect.succeed({ records: [] }),
}
