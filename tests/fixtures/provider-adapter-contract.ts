/**
 * Reusable provider adapter contract suite (#665).
 *
 * What a new provider must implement:
 * 1. A `ProviderAdapter` module with a stable `id` and explicit
 *    `capabilities` (`overlapMs`, `compatibility: 'per-record'`,
 *    `resolvesInstrument`, `resolvesMappings`) that calls
 *    `registerProviderAdapter` from its own module. No central table or engine
 *    switch: the engine only resolves registered ids.
 * 2. `parseSettings` and `parseCredentials` validate the provider-defined
 *    shape and fail with `IntegrationInputError` without echoing input or
 *    secrets.
 * 3. `validateCredentials` checks credentials against the provider (or its
 *    simulated boundary) and maps provider failures to sanitized typed errors:
 *    401/403 -> `IntegrationCredentialError`, 429 -> `IntegrationRateLimitError`
 *    with `retryAfterMs`, timeouts/network/5xx -> `IntegrationProviderError`
 *    with `retryable: true`, non-retryable provider errors with `retryable:
 *    false`.
 * 4. `initialFrom` defines the first instant of the initial range and optional
 *    `shouldResetCursor` states when a settings change requires re-reading old
 *    history.
 * 5. `fetchRange` returns normalized records with stable unique `externalId`,
 *    ISO `executedAt`, IANA `timeZone`, canonical exact decimal strings
 *    (plain, no exponent, trailing zeros trimmed), and per-record
 *    `compatibility`: `compatible`, `pending_review` or `incompatible`, always
 *    with a non-empty `compatibilityReason` when not compatible. Incompatible
 *    records carry only identity, instant and reason.
 * 6. Optional `validateAccount` rejects unsupported local accounts with
 *    `IntegrationInputError`; optional `resolve` resolves catalog instruments
 *    or provider mappings without touching Movements.
 *
 * A new provider's test file should call this suite with a subject describing
 * its valid/invalid samples and simulated failures, alongside its own
 * provider-specific contract tests. Suite subjects may use mocked HTTP or the
 * fake adapter fixture, but never the network.
 */

import Decimal from 'decimal.js'
import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'
import { isCanonicalDecimal } from '../../src/lib/money'
import type {
  NormalizedExternalRecord,
  ProviderAccount,
  ProviderAdapter,
  ProviderAdapterCapabilities,
  ProviderRangeResult,
} from '../../src/lib/server/integrations/contract'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationProviderError,
  IntegrationRateLimitError,
} from '../../src/lib/server/integrations/errors'

export interface ContractExpectedDecimals {
  quantity: string
  unitPrice: string
  fee: string
  amount: string
}

export interface ContractExpectedRecord {
  externalId: string
  compatibility: NormalizedExternalRecord['compatibility']
  compatibilityReason?: string
  decimals?: ContractExpectedDecimals
  side?: 'buy' | 'sell'
  symbol?: string
  currency?: string
}

export interface ProviderAdapterContractSubject<Credentials = unknown, Settings = unknown> {
  adapter: ProviderAdapter<Credentials, Settings>
  valid: {
    settingsInput: unknown
    settings: Settings
    credentialSecret: string
    credentials: Credentials
    account: ProviderAccount
  }
  invalid: {
    settings: readonly unknown[]
    credentialSecrets: readonly string[]
    account?: ProviderAccount
  }
  expected: {
    id: string
    capabilities: ProviderAdapterCapabilities
    initialFrom: number
    now: number
    cursorReset?: readonly { previous: Settings; next: Settings; expected: boolean }[]
  }
  /** Secrets, raw provider bodies or malformed inputs that must never leak into errors. */
  forbiddenLeaks: readonly string[]
  validateAccepted: () => Promise<void>
  validateRejected: () => Promise<unknown>
  fetchNormalized: () => Promise<ProviderRangeResult>
  expectedRecords: readonly ContractExpectedRecord[]
  rateLimit: {
    run: () => Promise<unknown>
    retryAfterMs: number
    forbiddenLeaks?: readonly string[]
  }
  timeout: {
    run: () => Promise<unknown>
    forbiddenLeaks?: readonly string[]
  }
  providerFailure?: {
    run: () => Promise<unknown>
    retryable: boolean
    forbiddenLeaks?: readonly string[]
  }
}

type AdapterRejection = Error & {
  _tag?: string
  retryable?: boolean
  retryAfterMs?: number
}

async function rejectionOf(run: () => Promise<unknown>): Promise<AdapterRejection> {
  let caught: unknown
  try {
    await run()
  } catch (error) {
    caught = error
  }
  expect(caught, 'la operación debía fallar').toBeDefined()
  return caught as AdapterRejection
}

function expectNoLeak(value: unknown, forbidden: readonly string[]): void {
  const serialized = `${JSON.stringify(value) ?? ''} ${value instanceof Error ? value.message : ''} ${String(value)}`
  for (const secret of forbidden) {
    expect(serialized, `el error no debe filtrar ${secret}`).not.toContain(secret)
  }
}

function expectExactDecimal(
  value: string | null | undefined,
  expected: string | undefined,
  label: string,
): void {
  expect(typeof value, label).toBe('string')
  expect(value, label).not.toBe('')
  expect(isCanonicalDecimal(value!), `${label} no es decimal canónico`).toBe(true)
  expect(new Decimal(value!).toFixed(), `${label} no está normalizado`).toBe(value)
  expect(new Decimal(value!).isFinite(), `${label} no es finito`).toBe(true)
  if (expected !== undefined) expect(value, label).toBe(expected)
}

function expectFullRecord(
  record: Extract<NormalizedExternalRecord, { compatibility: 'compatible' | 'pending_review' }>,
  expected: ContractExpectedRecord,
  forbiddenLeaks: readonly string[],
): void {
  expect(Number.isFinite(Date.parse(record.executedAt)), 'executedAt ISO').toBe(true)
  expect(() => new Intl.DateTimeFormat('en', { timeZone: record.timeZone })).not.toThrow()
  expect(['buy', 'sell']).toContain(record.side)
  expect(record.symbol.trim()).not.toBe('')
  expect(record.currency.trim()).not.toBe('')
  if (expected.side) expect(record.side).toBe(expected.side)
  if (expected.symbol) expect(record.symbol).toBe(expected.symbol)
  if (expected.currency) expect(record.currency).toBe(expected.currency)
  expectExactDecimal(record.quantity, expected.decimals?.quantity, 'quantity')
  expectExactDecimal(record.unitPrice, expected.decimals?.unitPrice, 'unitPrice')
  expectExactDecimal(record.fee, expected.decimals?.fee, 'fee')
  expectExactDecimal(record.amount, expected.decimals?.amount, 'amount')
  expectNoLeak(record, forbiddenLeaks)
}

export function describeProviderAdapterContract<Credentials, Settings>(
  name: string,
  subject: () => ProviderAdapterContractSubject<Credentials, Settings>,
): void {
  describe(name, () => {
    it('declara id, capacidades, ajustes, credenciales, rango inicial y reinicio de cursor', async () => {
      const current = subject()
      const { adapter, expected, valid, invalid } = current

      expect(adapter.id).toBe(expected.id)
      expect(adapter.capabilities).toEqual(expected.capabilities)

      await expect(Effect.runPromise(adapter.parseSettings(valid.settingsInput))).resolves.toEqual(
        valid.settings,
      )
      await expect(
        Effect.runPromise(adapter.parseCredentials(valid.credentialSecret)),
      ).resolves.toEqual(valid.credentials)
      expect(adapter.initialFrom(valid.settings, expected.now)).toBe(expected.initialFrom)

      for (const { previous, next, expected: resets } of expected.cursorReset ?? []) {
        expect(adapter.shouldResetCursor?.(previous, next) ?? false).toBe(resets)
      }

      for (const settingsInput of invalid.settings) {
        const error = await rejectionOf(() =>
          Effect.runPromise(adapter.parseSettings(settingsInput)),
        )
        expect(error).toBeInstanceOf(IntegrationInputError)
        expectNoLeak(error, current.forbiddenLeaks)
      }

      for (const secret of invalid.credentialSecrets) {
        const error = await rejectionOf(() => Effect.runPromise(adapter.parseCredentials(secret)))
        expect(error).toBeInstanceOf(IntegrationInputError)
        expectNoLeak(error, current.forbiddenLeaks)
      }
    })

    it('valida cuenta y credenciales contra el proveedor con errores tipados y saneados', async () => {
      const current = subject()
      const { adapter, valid, invalid } = current

      await expect(current.validateAccepted()).resolves.toBeUndefined()

      const rejected = await rejectionOf(current.validateRejected)
      expect(rejected).toBeInstanceOf(IntegrationCredentialError)
      expectNoLeak(rejected, current.forbiddenLeaks)

      if (invalid.account) {
        expect(adapter.validateAccount).toBeTypeOf('function')
        if (adapter.validateAccount) {
          const accountError = await rejectionOf(() =>
            Effect.runPromise(
              adapter.validateAccount!({
                account: invalid.account!,
                settings: valid.settings,
              }),
            ),
          )
          expect(accountError).toBeInstanceOf(IntegrationInputError)
          expectNoLeak(accountError, current.forbiddenLeaks)
        }
      }
    })

    it('normaliza identidades, decimales exactos y compatibilidad declarada por registro', async () => {
      const current = subject()
      const result = await current.fetchNormalized()
      const records = result.records

      expect(records).toHaveLength(current.expectedRecords.length)
      const ids = records.map((record) => record.externalId)
      for (const id of ids) expect(id.trim()).not.toBe('')
      expect(new Set(ids).size, 'identidades externas únicas').toBe(ids.length)

      for (const expected of current.expectedRecords) {
        const record = records.find((candidate) => candidate.externalId === expected.externalId)
        expect(record, `falta el registro ${expected.externalId}`).toBeDefined()
        if (!record) continue
        expect(record.compatibility).toBe(expected.compatibility)

        if (record.compatibility === 'incompatible') {
          expect(record.compatibilityReason.trim()).not.toBe('')
          if (expected.compatibilityReason !== undefined) {
            expect(record.compatibilityReason).toBe(expected.compatibilityReason)
          }
          expect(Object.keys(record).sort()).toEqual([
            'compatibility',
            'compatibilityReason',
            'executedAt',
            'externalId',
          ])
          expect(record.executedAt === null || Number.isFinite(Date.parse(record.executedAt))).toBe(
            true,
          )
          expectNoLeak(record, current.forbiddenLeaks)
          continue
        }

        expectFullRecord(record, expected, current.forbiddenLeaks)
        if (record.compatibility === 'pending_review') {
          expect(record.compatibilityReason.trim()).not.toBe('')
          if (expected.compatibilityReason !== undefined) {
            expect(record.compatibilityReason).toBe(expected.compatibilityReason)
          }
        } else {
          expect(record.compatibilityReason ?? null).toBeNull()
        }
      }
    })

    it('mapea rate limit, timeout y fallo del proveedor a errores tipados y saneados', async () => {
      const current = subject()

      const limited = await rejectionOf(current.rateLimit.run)
      expect(limited).toBeInstanceOf(IntegrationRateLimitError)
      expect(limited.retryAfterMs).toBe(current.rateLimit.retryAfterMs)
      expectNoLeak(limited, [
        ...current.forbiddenLeaks,
        ...(current.rateLimit.forbiddenLeaks ?? []),
      ])

      const timedOut = await rejectionOf(current.timeout.run)
      expect(timedOut).toBeInstanceOf(IntegrationProviderError)
      expect(timedOut.retryable).toBe(true)
      expectNoLeak(timedOut, [...current.forbiddenLeaks, ...(current.timeout.forbiddenLeaks ?? [])])

      if (current.providerFailure) {
        const failed = await rejectionOf(current.providerFailure.run)
        expect(failed).toBeInstanceOf(IntegrationProviderError)
        expect(failed.retryable).toBe(current.providerFailure.retryable)
        expectNoLeak(failed, [
          ...current.forbiddenLeaks,
          ...(current.providerFailure.forbiddenLeaks ?? []),
        ])
      }
    })
  })
}
