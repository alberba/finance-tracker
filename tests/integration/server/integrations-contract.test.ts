import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Effect } from 'effect'
import { createTestDb, type TestDatabase } from './setup'
import * as users from '../../../src/db/repositories/users'
import * as market from '../../../src/db/repositories/market'
import { runWithDb } from '../../../src/db/database'
import { runServer } from '../../../src/lib/server/runtime'
import {
  bitvavoAdapter,
  connectionSchema,
  type BitvavoCredentials,
  type BitvavoSettings,
} from '../../../src/lib/server/bitvavo/adapter'
import type {
  IntegrationServices,
  NormalizedExternalRecord,
} from '../../../src/lib/server/integrations/contract'
import { IntegrationInputError } from '../../../src/lib/server/integrations/errors'
import {
  hasProviderAdapter,
  registerProviderAdapter,
  resolveProviderAdapter,
} from '../../../src/lib/server/integrations/registry'
import fixture from '../../unit/fixtures/bitvavo-real-sanitized.json'
import {
  createFakeProviderAdapter,
  FAKE_PROVIDER_ID,
  FAKE_PROVIDER_OVERLAP_MS,
  FAKE_PROVIDER_TOKEN,
  fakeProviderSampleRecords,
  minimalFakeProviderAdapter,
  type FakeProviderCredentials,
  type FakeProviderSettings,
} from '../../fixtures/fake-provider-adapter'
import {
  describeProviderAdapterContract,
  type ProviderAdapterContractSubject,
} from '../../fixtures/provider-adapter-contract'

const bitvavoSettings: BitvavoSettings = { startDate: '2020-01-01', timeZone: 'Europe/Madrid' }
const bitvavoCredentials: BitvavoCredentials = { apiKey: 'test-key', apiSecret: 'test-secret' }
const fakeSettings: FakeProviderSettings = {
  startAt: Date.parse('2026-01-01T00:00:00.000Z'),
  timeZone: 'Europe/Madrid',
}
const fakeCredentials: FakeProviderCredentials = { token: FAKE_PROVIDER_TOKEN }

let testDb: TestDatabase

beforeEach(() => {
  testDb = createTestDb()
})
afterEach(() => testDb.close())

registerProviderAdapter(minimalFakeProviderAdapter)

function bitvavoSubject(): ProviderAdapterContractSubject<BitvavoCredentials, BitvavoSettings> {
  const now = Date.parse('2020-02-01T00:00:00.000Z')
  const account = {
    id: 'account',
    name: 'Cuenta',
    kind: 'cash',
    currency: 'EUR',
    isArchived: false,
  }
  const nonEuro = {
    ...fixture.transactions[0],
    transactionId: 'example-usd',
    executedAt: '2020-01-02T10:00:00.000Z',
    priceCurrency: 'USD',
  }
  const json =
    (items: unknown[]): typeof fetch =>
    async () =>
      Response.json({ items, currentPage: 1, totalPages: 1 })
  const status =
    (code: number, headers?: Record<string, string>): typeof fetch =>
    async () =>
      new Response('provider-private-body', { status: code, headers })
  const fetchRange = () =>
    bitvavoAdapter.fetchRange({
      credentials: bitvavoCredentials,
      settings: bitvavoSettings,
      from: Date.parse('2019-12-31T00:00:00.000Z'),
      to: now,
      cursor: null,
    })
  const validate = (credentials = bitvavoCredentials) =>
    bitvavoAdapter.validateCredentials({
      credentials,
      settings: bitvavoSettings,
      account,
      now,
    })

  return {
    adapter: bitvavoAdapter,
    valid: {
      settingsInput: bitvavoSettings,
      settings: bitvavoSettings,
      credentialSecret: JSON.stringify(bitvavoCredentials),
      credentials: bitvavoCredentials,
      account,
    },
    invalid: {
      settings: [
        { startDate: 'no', timeZone: 'Europe/Madrid' },
        { ...bitvavoSettings, leak: 'leak-me' },
      ],
      credentialSecrets: [
        '{"apiKey":"leak-me"',
        JSON.stringify({ apiKey: 'leak-me', apiSecret: 'leak-me', extra: 'leak-me' }),
      ],
      account: { id: 'account', kind: 'liability', currency: 'USD', isArchived: true },
    },
    expected: {
      id: 'bitvavo',
      capabilities: {
        overlapMs: 7 * 86_400_000,
        compatibility: 'per-record',
        resolvesInstrument: true,
        resolvesMappings: false,
      },
      initialFrom: Date.parse('2019-12-31T00:00:00.000Z'),
      now,
      cursorReset: [
        {
          previous: bitvavoSettings,
          next: { ...bitvavoSettings, startDate: '2019-12-01' },
          expected: true,
        },
        {
          previous: bitvavoSettings,
          next: { ...bitvavoSettings, startDate: '2020-02-01' },
          expected: false,
        },
      ],
    },
    forbiddenLeaks: ['test-secret', 'leak-me', 'provider-private-body'],
    validateAccepted: () => runServer(testDb.db, validate(), json([])),
    validateRejected: () =>
      runServer(testDb.db, validate({ apiKey: 'leak-me', apiSecret: 'leak-me' }), status(401)),
    fetchNormalized: () =>
      runServer(testDb.db, fetchRange(), json([...fixture.transactions, nonEuro])),
    expectedRecords: [
      {
        externalId: 'example-1',
        compatibility: 'compatible',
        side: 'buy',
        symbol: 'BTC',
        currency: 'EUR',
        decimals: {
          quantity: '0.00008878285',
          unitPrice: '76953',
          fee: '0.01789334395',
          amount: '6.85',
        },
      },
      {
        externalId: 'example-2',
        compatibility: 'compatible',
        side: 'sell',
        symbol: 'BTC',
        currency: 'EUR',
        decimals: {
          quantity: '0.00074064803',
          unitPrice: '78957',
          fee: '0.14748650471',
          amount: '58.33186',
        },
      },
      {
        externalId: 'example-usd',
        compatibility: 'incompatible',
        compatibilityReason: 'Precio y comisión deben estar en EUR.',
      },
    ],
    rateLimit: {
      retryAfterMs: 120_000,
      run: () => runServer(testDb.db, fetchRange(), status(429, { 'Retry-After': '120' })),
    },
    timeout: {
      run: () =>
        runServer(testDb.db, fetchRange(), async () => {
          throw new DOMException('simulated timeout', 'AbortError')
        }),
    },
    providerFailure: {
      retryable: false,
      run: () => runServer(testDb.db, fetchRange(), status(400)),
    },
  }
}

function fakeSubject(): ProviderAdapterContractSubject<
  FakeProviderCredentials,
  FakeProviderSettings
> {
  const controller = createFakeProviderAdapter({
    initial: { records: fakeProviderSampleRecords() },
  })
  const { adapter } = controller
  const account = {
    id: 'fake-account',
    name: 'Cuenta falso',
    kind: 'cash',
    currency: 'EUR',
    isArchived: false,
  }
  const now = Date.parse('2026-06-01T00:00:00.000Z')
  const run = <A, E>(effect: Effect.Effect<A, E, IntegrationServices>) =>
    runServer(testDb.db, effect)
  const fetchRange = () =>
    adapter.fetchRange({
      credentials: fakeCredentials,
      settings: fakeSettings,
      from: 0,
      to: now,
      cursor: null,
    })
  const validate = (credentials = fakeCredentials) =>
    adapter.validateCredentials({ credentials, settings: fakeSettings, account, now })

  return {
    adapter,
    valid: {
      settingsInput: fakeSettings,
      settings: fakeSettings,
      credentialSecret: JSON.stringify(fakeCredentials),
      credentials: fakeCredentials,
      account,
    },
    invalid: {
      settings: [
        null,
        { startAt: 'leak-me' },
        { startAt: 1, timeZone: 'Not/AZone' },
        { startAt: 1, extra: 'leak-me' },
      ],
      credentialSecrets: [
        '{"token":"leak-me"',
        JSON.stringify({ token: 'leak-me', extra: 'leak-me' }),
        '',
      ],
      account: { id: 'fake-account', kind: 'liability', currency: 'USD', isArchived: true },
    },
    expected: {
      id: FAKE_PROVIDER_ID,
      capabilities: {
        overlapMs: FAKE_PROVIDER_OVERLAP_MS,
        compatibility: 'per-record',
        resolvesInstrument: true,
        resolvesMappings: false,
      },
      initialFrom: fakeSettings.startAt,
      now,
      cursorReset: [
        {
          previous: fakeSettings,
          next: { ...fakeSettings, startAt: fakeSettings.startAt - 1 },
          expected: true,
        },
        {
          previous: fakeSettings,
          next: { ...fakeSettings, startAt: fakeSettings.startAt + 1 },
          expected: false,
        },
      ],
    },
    forbiddenLeaks: [FAKE_PROVIDER_TOKEN, 'leak-me', 'provider-private-body'],
    validateAccepted: () => run(validate()),
    validateRejected: () => {
      controller.state.rejectCredential = true
      return run(validate({ token: 'leak-me' }))
    },
    fetchNormalized: () => run(fetchRange()),
    expectedRecords: [
      {
        externalId: 'fake-buy-1',
        compatibility: 'compatible',
        side: 'buy',
        symbol: 'ACME',
        currency: 'EUR',
        decimals: {
          quantity: '0.000000000125',
          unitPrice: '43210.123456789012',
          fee: '0.000000000001',
          amount: '0.005401265432',
        },
      },
      {
        externalId: 'fake-review-1',
        compatibility: 'pending_review',
        compatibilityReason: 'El proveedor falso pide revisión para esta operación.',
        side: 'sell',
        symbol: 'ACME',
        currency: 'EUR',
        decimals: {
          quantity: '2.000000000001',
          unitPrice: '10.123456789012',
          fee: '0.010000000001',
          amount: '20.256913578035',
        },
      },
      {
        externalId: 'fake-unsupported-1',
        compatibility: 'incompatible',
        compatibilityReason: 'Operación no soportada por el contrato del proveedor falso.',
      },
    ],
    rateLimit: {
      retryAfterMs: 120_000,
      run: () => {
        controller.state.fetchFailure = {
          kind: 'rate_limit',
          retryAfterMs: 120_000,
          message: 'El proveedor falso ha limitado las consultas.',
        }
        return run(fetchRange())
      },
    },
    timeout: {
      run: () => {
        controller.state.fetchFailure = {
          kind: 'timeout',
          message: 'El proveedor falso agotó el tiempo de respuesta.',
        }
        return run(fetchRange())
      },
    },
    providerFailure: {
      retryable: false,
      run: () => {
        controller.state.fetchFailure = {
          kind: 'provider',
          retryable: false,
          message: 'Operación rechazada por el proveedor falso.',
        }
        return run(fetchRange())
      },
    },
  }
}

describeProviderAdapterContract('contrato del adaptador Bitvavo real (#660/#665)', bitvavoSubject)
describeProviderAdapterContract('contrato del adaptador falso reutilizable (#665)', fakeSubject)

describe('contrato de adaptador de proveedor (#660)', () => {
  it('registra Bitvavo de forma explícita y conserva su esquema de conexión', async () => {
    expect(hasProviderAdapter('bitvavo')).toBe(true)
    const adapter = await Effect.runPromise(resolveProviderAdapter('bitvavo'))
    expect(adapter.id).toBe('bitvavo')
    expect(connectionSchema.parse({ accountId: 'a', ...bitvavoSettings })).toEqual({
      accountId: 'a',
      ...bitvavoSettings,
    })
    expect(adapter.presentation).toMatchObject({ name: 'Bitvavo', initials: 'BV' })
    expect(bitvavoAdapter.presentation?.name).toBe('Bitvavo')
    expect(adapter.capabilities).toEqual({
      overlapMs: 7 * 86_400_000,
      compatibility: 'per-record',
      resolvesInstrument: true,
      resolvesMappings: false,
    })
  })

  it('resuelve un instrumento existente del usuario por símbolo cripto', async () => {
    const user = await runWithDb(testDb.db, users.create({ email: 'adapter@example.com' }))
    const btc = await runWithDb(
      testDb.db,
      market.createInstrument({ symbol: 'BTC', market: 'cripto', type: 'crypto', currency: 'EUR' }),
    )
    await runWithDb(testDb.db, market.createUserInstrument(user.id, { instrumentId: btc.id }))
    const resolved = await runServer(
      testDb.db,
      bitvavoAdapter.resolve!({
        record: {
          externalId: 'ext-1',
          executedAt: '2020-01-01T00:00:00.000Z',
          timeZone: 'Europe/Madrid',
          side: 'buy',
          symbol: 'BTC',
          quantity: '1',
          unitPrice: '100',
          fee: '0',
          amount: '100',
          currency: 'EUR',
          compatibility: 'compatible',
        } satisfies NormalizedExternalRecord,
        settings: bitvavoSettings,
        userId: user.id,
        accountId: null,
      }),
    )
    expect(resolved).toEqual({ instrumentId: btc.id })
    const unknown = await runServer(
      testDb.db,
      bitvavoAdapter.resolve!({
        record: {
          externalId: 'ext-2',
          executedAt: '2020-01-01T00:00:00.000Z',
          timeZone: 'Europe/Madrid',
          side: 'buy',
          symbol: 'UNKNOWN',
          quantity: '1',
          unitPrice: '100',
          fee: '0',
          amount: '100',
          currency: 'EUR',
          compatibility: 'compatible',
        } satisfies NormalizedExternalRecord,
        settings: bitvavoSettings,
        userId: user.id,
        accountId: null,
      }),
    )
    expect(unknown?.instrumentId).toEqual(expect.any(String))
    expect(
      (await runWithDb(testDb.db, market.getInstrumentByIdentity('UNKNOWN', 'cripto')))?.id,
    ).toBe(unknown?.instrumentId)
  })

  it('acepta un adaptador falso mínimo sin hooks opcionales en el registro', async () => {
    const adapter = await Effect.runPromise(resolveProviderAdapter('fake-minimal'))
    expect(adapter.capabilities).toEqual({
      overlapMs: 0,
      compatibility: 'per-record',
      resolvesInstrument: false,
      resolvesMappings: false,
    })
    const inputError = await Effect.runPromise(Effect.flip(adapter.parseSettings({ since: 1 })))
    expect(inputError).toBeInstanceOf(IntegrationInputError)
    expect(inputError.message).toBe('Ajustes mínimos inválidos.')
    const result = await runServer(
      testDb.db,
      adapter.fetchRange({
        credentials: { key: 'k' },
        settings: { since: 1 },
        from: 0,
        to: 1,
        cursor: null,
      }),
    )
    expect(result.records).toEqual([])
  })
})
