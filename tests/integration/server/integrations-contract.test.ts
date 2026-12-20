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
  type BitvavoSettings,
} from '../../../src/lib/server/bitvavo/adapter'
import type {
  NormalizedExternalRecord,
  ProviderAdapter,
} from '../../../src/lib/server/integrations/contract'
import {
  IntegrationInputError,
  IntegrationProviderNotFoundError,
} from '../../../src/lib/server/integrations/errors'
import {
  hasProviderAdapter,
  registerProviderAdapter,
  resolveProviderAdapter,
} from '../../../src/lib/server/integrations/registry'
import fixture from '../../unit/fixtures/bitvavo-real-sanitized.json'

const settings: BitvavoSettings = { startDate: '2020-01-01', timeZone: 'Europe/Madrid' }
const credentials = { apiKey: 'test-key', apiSecret: 'test-secret' }

let testDb: TestDatabase

beforeEach(() => {
  testDb = createTestDb()
})
afterEach(() => testDb.close())

async function rejectionOf(
  promise: Promise<unknown>,
): Promise<{ _tag?: string; message?: string }> {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught, 'la operación debía fallar').toBeDefined()
  return caught as { _tag?: string; message?: string }
}

function record(externalId: string): NormalizedExternalRecord {
  return {
    externalId,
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
  }
}

const minimalAdapter: ProviderAdapter<{ key: string }, { since: number }> = {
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
registerProviderAdapter(minimalAdapter)

describe('contrato de adaptador de proveedor (#660)', () => {
  it('declara capacidades explícitas y registra Bitvavo de forma explícita', async () => {
    expect(hasProviderAdapter('bitvavo')).toBe(true)
    const adapter = await Effect.runPromise(resolveProviderAdapter('bitvavo'))
    expect(adapter.id).toBe('bitvavo')
    expect(adapter.capabilities).toEqual({
      overlapMs: 7 * 86_400_000,
      compatibility: 'per-record',
      resolvesInstrument: true,
      resolvesMappings: false,
    })
    expect(connectionSchema.parse({ accountId: 'a', ...settings })).toEqual({
      accountId: 'a',
      ...settings,
    })
    expect(bitvavoAdapter.initialFrom(settings, Date.now())).toBe(
      Date.parse('2019-12-31T00:00:00.000Z'),
    )
    expect(
      bitvavoAdapter.shouldResetCursor?.({ ...settings, startDate: '2020-02-01' }, settings),
    ).toBe(true)
    expect(
      bitvavoAdapter.shouldResetCursor?.(settings, { ...settings, startDate: '2020-02-01' }),
    ).toBe(false)
  })

  it('sanea los errores de entrada del adaptador sin devolver el secreto', async () => {
    const badSettings = await Effect.runPromise(
      Effect.flip(bitvavoAdapter.parseSettings({ startDate: 'no', timeZone: 'Europe/Madrid' })),
    )
    expect(badSettings).toMatchObject({ _tag: 'IntegrationInputError' })
    const badSecret = await Effect.runPromise(
      Effect.flip(bitvavoAdapter.parseCredentials('{"apiKey":"leak-me"')),
    )
    expect(badSecret).toMatchObject({ _tag: 'IntegrationInputError' })
    expect(JSON.stringify(badSecret)).not.toContain('leak-me')

    const missing = await Effect.runPromise(Effect.flip(resolveProviderAdapter('missing-provider')))
    expect(missing).toBeInstanceOf(IntegrationProviderNotFoundError)
    expect(missing.message).not.toContain('missing-provider')
  })

  it('normaliza el historial de Bitvavo conservando identidades, decimales y compatibilidad', async () => {
    const nonEuro = {
      ...fixture.transactions[0],
      transactionId: 'example-usd',
      executedAt: '2020-01-02T10:00:00.000Z',
      priceCurrency: 'USD',
    }
    const http: typeof fetch = async () =>
      Response.json({
        items: [...fixture.transactions, nonEuro],
        currentPage: 1,
        totalPages: 1,
      })
    const result = await runServer(
      testDb.db,
      bitvavoAdapter.fetchRange({
        credentials,
        settings,
        from: Date.parse('2019-12-31T00:00:00.000Z'),
        to: Date.parse('2020-02-01T00:00:00.000Z'),
        cursor: null,
      }),
      http,
    )
    expect(result.records).toHaveLength(3)
    expect(result.records[0]).toMatchObject({
      externalId: 'example-1',
      executedAt: fixture.transactions[0].executedAt,
      timeZone: 'Europe/Madrid',
      side: 'buy',
      symbol: 'BTC',
      quantity: '0.00008878285',
      unitPrice: '76953',
      fee: '0.01789334395',
      amount: '6.85',
      currency: 'EUR',
      compatibility: 'compatible',
    })
    expect(result.records[1]).toMatchObject({
      externalId: 'example-2',
      side: 'sell',
      amount: '58.33186',
      compatibility: 'compatible',
    })
    expect(result.records[2]).toMatchObject({
      externalId: 'example-usd',
      executedAt: nonEuro.executedAt,
      compatibility: 'incompatible',
      compatibilityReason: 'Precio y comisión deben estar en EUR.',
    })
  })

  it('traduce las respuestas del proveedor a errores tipados y saneados', async () => {
    const http =
      (status: number, headers?: Record<string, string>): typeof fetch =>
      async () =>
        new Response('private-provider-body', { status, headers })
    const invalid = await rejectionOf(
      runServer(
        testDb.db,
        bitvavoAdapter.validateCredentials({
          credentials,
          settings,
          account: {
            id: 'account',
            kind: 'cash',
            currency: 'EUR',
            isArchived: false,
          },
          now: Date.parse('2020-01-02T00:00:00.000Z'),
        }),
        http(401),
      ),
    )
    expect(invalid).toMatchObject({ _tag: 'IntegrationCredentialError' })
    expect(JSON.stringify(invalid)).not.toContain('private-provider-body')
    expect(invalid.message).not.toContain('private-provider-body')

    const limited = await rejectionOf(
      runServer(
        testDb.db,
        bitvavoAdapter.fetchRange({
          credentials,
          settings,
          from: 0,
          to: Date.parse('2020-02-01T00:00:00.000Z'),
          cursor: null,
        }),
        http(429, { 'Retry-After': '120' }),
      ),
    )
    expect(limited).toMatchObject({ _tag: 'IntegrationRateLimitError', retryAfterMs: 120000 })
    expect(JSON.stringify(limited)).not.toContain('private-provider-body')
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
        record: record('ext-1'),
        settings,
        userId: user.id,
        accountId: null,
      }),
    )
    expect(resolved).toEqual({ instrumentId: btc.id })
    const unknown = await runServer(
      testDb.db,
      bitvavoAdapter.resolve!({
        record: { ...record('ext-2'), symbol: 'UNKNOWN' } as NormalizedExternalRecord,
        settings,
        userId: user.id,
        accountId: null,
      }),
    )
    expect(unknown?.instrumentId).toEqual(expect.any(String))
    expect(
      (await runWithDb(testDb.db, market.getInstrumentByIdentity('UNKNOWN', 'cripto')))?.id,
    ).toBe(unknown?.instrumentId)
  })

  it('acepta un adaptador falso mínimo sin ramas del proveedor en el registro', async () => {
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
