import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Effect } from 'effect'
import { createTestDb, type TestDatabase } from './setup'
import * as users from '../../../src/db/repositories/users'
import * as accounts from '../../../src/db/repositories/accounts'
import * as transactions from '../../../src/db/repositories/transactions'
import * as integrations from '../../../src/db/repositories/integrations'
import * as market from '../../../src/db/repositories/market'
import * as credentials from '../../../src/db/repositories/integration-credentials'
import { runWithDb } from '../../../src/db/database'
import { runServer } from '../../../src/lib/server/runtime'
import {
  confirmIntegrationPreview,
  configureIntegration,
  disconnectIntegration,
  previewIntegration,
  syncIntegration,
} from '../../../src/lib/server/integrations/engine'
import type {
  NormalizedExternalRecord,
  ProviderAdapter,
} from '../../../src/lib/server/integrations/contract'
import {
  registerProviderAdapter,
  resolveProviderAdapter,
} from '../../../src/lib/server/integrations/registry'
import {
  IntegrationCredentialError,
  IntegrationInputError,
  IntegrationProviderError,
} from '../../../src/lib/server/integrations/errors'
import { listChangesSince } from '../../../src/db/repositories/sync'

const PROVIDER = 'fake-provider'
const env = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }
const START = Date.parse('2024-01-01T00:00:00.000Z')

interface FakeCredentials {
  token: string
}
interface FakeSettings {
  startAt: number
  timeZone?: string
}
interface FakeState {
  validateCalls: number
  fetchInputs: Array<{
    credentials: FakeCredentials
    settings: FakeSettings
    from: number
    to: number
    cursor: string | null
  }>
  records: NormalizedExternalRecord[]
  nextCursor?: string | null
  rejectCredential: boolean
  fetchError: boolean
  resolvedInstrumentId: string | null
}

let fakeState: FakeState = {
  validateCalls: 0,
  fetchInputs: [],
  records: [],
  rejectCredential: false,
  fetchError: false,
  resolvedInstrumentId: null,
}

const fakeAdapter: ProviderAdapter<FakeCredentials, FakeSettings> = {
  id: PROVIDER,
  capabilities: {
    overlapMs: 1000,
    compatibility: 'per-record',
    resolvesInstrument: true,
    resolvesMappings: false,
  },
  parseSettings: (input) =>
    Effect.try({
      try: () => {
        const value = input as Partial<FakeSettings> | null
        if (!value || typeof value.startAt !== 'number' || !Number.isFinite(value.startAt)) {
          throw new Error('bad settings')
        }
        return { startAt: value.startAt, timeZone: value.timeZone }
      },
      catch: () => new IntegrationInputError({ message: 'Ajustes ficticios inválidos.' }),
    }),
  parseCredentials: (secret) =>
    Effect.try({
      try: () => {
        const value = JSON.parse(secret) as Partial<FakeCredentials>
        if (typeof value.token !== 'string' || !value.token) throw new Error('bad secret')
        return { token: value.token }
      },
      catch: () => new IntegrationInputError({ message: 'Credenciales ficticias inválidas.' }),
    }),
  validateAccount: ({ account }) =>
    account.currency === 'EUR'
      ? Effect.void
      : Effect.fail(new IntegrationInputError({ message: 'Selecciona una cuenta EUR propia.' })),
  validateCredentials: (input) =>
    Effect.sync(() => {
      fakeState.validateCalls++
    }).pipe(
      Effect.flatMap(() =>
        fakeState.rejectCredential || input.credentials.token !== 'secret-token'
          ? Effect.fail(new IntegrationCredentialError({ message: 'Credenciales rechazadas.' }))
          : Effect.void,
      ),
    ),
  initialFrom: (settings) => settings.startAt,
  fetchRange: (input) =>
    Effect.suspend(() => {
      fakeState.fetchInputs.push({
        credentials: input.credentials,
        settings: input.settings,
        from: input.from,
        to: input.to,
        cursor: input.cursor,
      })
      if (fakeState.fetchError) {
        return Effect.fail(
          new IntegrationProviderError({ message: 'Proveedor caído.', retryable: true }),
        )
      }
      return Effect.succeed({
        records: fakeState.records,
        ...(fakeState.nextCursor !== undefined ? { nextCursor: fakeState.nextCursor } : {}),
      })
    }),
  resolve: () =>
    Effect.succeed(
      fakeState.resolvedInstrumentId ? { instrumentId: fakeState.resolvedInstrumentId } : null,
    ),
  shouldResetCursor: (previous, next) => next.startAt < previous.startAt,
}

registerProviderAdapter(fakeAdapter)

let testDb: TestDatabase

beforeEach(() => {
  testDb = createTestDb()
  fakeState = {
    validateCalls: 0,
    fetchInputs: [],
    records: [],
    rejectCredential: false,
    fetchError: false,
    resolvedInstrumentId: null,
  }
})
afterEach(() => testDb.close())

const db = <A, E>(effect: Parameters<typeof runWithDb<A, E>>[1]) => runWithDb(testDb.db, effect)
const run = <A, E>(effect: Parameters<typeof runServer<A, E>>[1]) => runServer(testDb.db, effect)

async function seed(email = 'owner@example.com') {
  const user = await db(users.create({ email }))
  const account = await db(
    accounts.create(user.id, { name: 'Cuenta', kind: 'cash', currency: 'EUR', openingBalance: 0 }),
  )
  const investment = await db(
    accounts.create(user.id, {
      name: 'Inversión',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const instrument = await db(
    market.createInstrument({
      symbol: 'ABC',
      market: 'XETRA',
      type: 'etf',
      currency: 'EUR',
    }),
  )
  await db(
    market.createInstrument({
      symbol: 'XYZ',
      market: 'XETRA',
      type: 'etf',
      currency: 'EUR',
    }),
  )
  return { user, account, investment, instrument }
}

const secret = JSON.stringify({ token: 'secret-token' })
const settings = { startAt: START }

function compatible(
  externalId: string,
  executedAt: string,
  patch: Partial<Extract<NormalizedExternalRecord, { compatibility: 'compatible' }>> = {},
): NormalizedExternalRecord {
  return {
    externalId,
    executedAt,
    timeZone: 'Europe/Madrid',
    side: 'buy',
    symbol: 'ABC',
    quantity: '2',
    unitPrice: '10',
    fee: '0.5',
    amount: '20.5',
    currency: 'EUR',
    compatibility: 'compatible',
    ...patch,
  }
}

function incompatible(externalId: string, executedAt: string | null): NormalizedExternalRecord {
  return {
    externalId,
    executedAt,
    compatibility: 'incompatible',
    compatibilityReason: 'Solo se admiten compras y ventas.',
  }
}

async function configured() {
  const { user, account, investment, instrument } = await seed()
  const connection = await run(
    configureIntegration(
      user.id,
      {
        provider: PROVIDER,
        accountId: account.id,
        settings,
        credentialSecret: secret,
      },
      env,
    ),
  )
  return { user, account, investment, instrument, connection }
}

async function importedInitial(records: NormalizedExternalRecord[]) {
  const { user, account, investment, instrument, connection } = await configured()
  fakeState.records = records
  const preview = await run(previewIntegration(user.id, connection.id, env))
  await run(confirmIntegrationPreview(user.id, preview.id, []))
  return { user, account, investment, instrument, connection }
}

const movementsCount = (userId: string) => db(transactions.listByUser(userId))

describe('motor genérico de integraciones (#660)', () => {
  it('valida credenciales y guarda la conexión genérica sin secretos en auditoría', async () => {
    const { user, account } = await seed()
    const connection = await run(
      configureIntegration(
        user.id,
        {
          provider: PROVIDER,
          accountId: account.id,
          settings,
          credentialSecret: secret,
        },
        env,
      ),
    )
    expect(connection).toMatchObject({
      provider: PROVIDER,
      accountId: account.id,
      settings,
      cursor: null,
      lastAttemptStatus: null,
      needsAttention: false,
    })
    expect(fakeState.validateCalls).toBe(1)
    const raw = testDb.sqlite
      .prepare('SELECT ciphertext FROM integration_credentials WHERE provider = ?')
      .get(PROVIDER) as { ciphertext: string }
    expect(raw.ciphertext).not.toContain('secret-token')
    const audit = await db(integrations.listIntegrationAudit(user.id, PROVIDER))
    expect(audit).toMatchObject([
      {
        provider: PROVIDER,
        action: 'configure',
        outcome: 'success',
        detail: { credentialReplaced: true, settingsChanged: false, cursorReset: false },
      },
    ])
    expect(JSON.stringify(audit)).not.toContain('secret-token')

    fakeState.rejectCredential = true
    await expect(
      run(
        configureIntegration(
          user.id,
          {
            provider: PROVIDER,
            connectionId: connection.id,
            accountId: account.id,
            settings,
            credentialSecret: JSON.stringify({ token: 'bad-token' }),
          },
          env,
        ),
      ),
    ).rejects.toThrow('Credenciales rechazadas.')
    const afterFailure = await db(integrations.getConnection(user.id, connection.id))
    expect(afterFailure?.version).toBe(connection.version)
    const failedAudit = await db(integrations.listIntegrationAudit(user.id, PROVIDER))
    expect(failedAudit.at(-1)).toMatchObject({
      action: 'configure',
      outcome: 'failed',
      detail: { credentialReplaced: true },
    })
    expect(JSON.stringify(failedAudit)).not.toContain('bad-token')

    await expect(
      run(
        configureIntegration(
          user.id,
          {
            provider: 'unknown-provider',
            accountId: account.id,
            settings,
            credentialSecret: secret,
          },
          env,
        ),
      ),
    ).rejects.toThrow('no está registrado')
    expect(() => resolveProviderAdapter(PROVIDER)).not.toThrow()
  })

  it('persiste la vista previa con identidad y resoluciones, y reintenta sin duplicar', async () => {
    const { user, account, investment, instrument, connection } = await configured()
    const manual = await db(
      transactions.create(user.id, {
        accountId: account.id,
        destinationAccountId: investment.id,
        type: 'investment',
        date: '2024-01-02',
        time: '11:00:00',
        description: 'Manual',
        amount: 20.5,
        currency: 'EUR',
        declared: true,
        operation: {
          instrumentId: instrument.id,
          side: 'buy',
          units: 2,
          unitPrice: 10,
          fee: 0.5,
        },
      }),
    )
    fakeState.records = [
      compatible('ext-1', '2024-01-02T10:00:00.000Z'),
      compatible('ext-2', '2024-01-03T10:00:00.000Z'),
    ]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    expect(preview).toMatchObject({
      connectionId: connection.id,
      connectionVersion: connection.version,
      provider: PROVIDER,
      accountId: account.id,
      from: START,
    })
    expect(preview.id).toEqual(expect.any(String))
    expect(preview.operations[0]).toMatchObject({
      externalId: 'ext-1',
      compatibility: 'compatible',
      amount: '20.5',
      alreadyImported: false,
      suggestion: 'review',
      candidates: [{ id: manual.id, kind: 'manualMovement' }],
    })
    expect(preview.operations[1]).toMatchObject({ externalId: 'ext-2', candidates: [] })

    await expect(run(confirmIntegrationPreview(user.id, preview.id, []))).rejects.toThrow(
      'duplicados',
    )

    testDb.sqlite.exec(
      "CREATE TRIGGER fail_ext2 BEFORE INSERT ON provider_operations WHEN NEW.external_id = 'ext-2' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
    )
    await expect(
      run(
        confirmIntegrationPreview(user.id, preview.id, [
          { externalId: 'ext-1', transactionId: manual.id },
        ]),
      ),
    ).rejects.toThrow('reintentar')
    expect((await db(integrations.getConnection(user.id, connection.id)))?.cursor).toBeNull()
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(1)
    expect(await db(integrations.listMovementLinksByUser(user.id))).toHaveLength(1)
    const lock = testDb.sqlite
      .prepare('SELECT lock_token FROM integration_connections WHERE id = ?')
      .get(connection.id) as { lock_token: string | null }
    expect(lock.lock_token).toBeNull()
    const storedPreview = await db(integrations.getPreview(user.id, preview.id))
    expect(storedPreview).toMatchObject({ status: 'processing' })

    await expect(
      run(
        confirmIntegrationPreview(user.id, preview.id, [
          { externalId: 'ext-1', transactionId: null },
        ]),
      ),
    ).rejects.toThrow('mismas resoluciones')

    testDb.sqlite.exec('DROP TRIGGER fail_ext2')
    const resumed = await run(
      confirmIntegrationPreview(user.id, preview.id, [
        { externalId: 'ext-1', transactionId: manual.id },
      ]),
    )
    expect(resumed.counts).toEqual({ created: 1, updated: 0, unchanged: 1, skipped: 0 })
    const finished = await db(integrations.getConnection(user.id, connection.id))
    expect(finished).toMatchObject({
      cursor: '2024-01-03T10:00:00.000Z',
      lastAttemptStatus: 'success',
      lastCounts: { created: 1, updated: 0, unchanged: 1, skipped: 0 },
      needsAttention: false,
    })
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(2)
    expect(await db(integrations.listMovementLinksByUser(user.id))).toHaveLength(2)
    expect(await db(integrations.getPreview(user.id, preview.id))).toMatchObject({
      status: 'complete',
    })
    const again = await run(
      confirmIntegrationPreview(user.id, preview.id, [
        { externalId: 'ext-1', transactionId: manual.id },
      ]),
    )
    expect(again.counts).toEqual({ created: 0, updated: 0, unchanged: 0, skipped: 0 })
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(2)
    expect(await db(integrations.listMovementLinksByUser(user.id))).toHaveLength(2)

    const audit = await db(integrations.listIntegrationAudit(user.id, PROVIDER))
    expect(audit.map((event) => `${event.action}:${event.outcome}`)).toEqual(
      expect.arrayContaining(['configure:success', 'credential_read:success', 'sync:success']),
    )
    const serialized = JSON.stringify(audit)
    for (const forbidden of ['secret-token', 'ext-1', 'ext-2', 'ABC', manual.id])
      expect(serialized).not.toContain(forbidden)
  })

  it('sincroniza con lease por conexión, solape, y solo avanza el cursor al cerrar el rango', async () => {
    const t1 = '2024-01-02T10:00:00.000Z'
    const { user, connection } = await importedInitial([compatible('ext-1', t1)])
    const initial = await db(integrations.getConnection(user.id, connection.id))
    expect(initial?.cursor).toBe(t1)
    expect(initial?.lastSuccessAt).toEqual(expect.any(String))

    const t2 = '2024-01-03T10:00:00.000Z'
    fakeState.records = [compatible('ext-1', t1), compatible('ext-2', t2)]
    fakeState.fetchInputs = []
    const synced = await run(syncIntegration(user.id, connection.id, env))
    expect(synced).toEqual({
      status: 'success',
      counts: { created: 1, updated: 0, unchanged: 1, skipped: 0 },
    })
    expect(fakeState.fetchInputs.at(-1)).toMatchObject({
      from: Date.parse(t1) - 1000,
      cursor: t1,
    })
    expect((await db(integrations.getConnection(user.id, connection.id)))?.cursor).toBe(t2)

    await db(
      integrations.acquireConnectionLease(user.id, connection.id, 'other-run', Date.now(), 60_000),
    )
    await expect(run(syncIntegration(user.id, connection.id, env))).rejects.toThrow('en curso')
    expect((await db(integrations.getConnection(user.id, connection.id)))?.lastAttemptStatus).toBe(
      'success',
    )
    await db(integrations.releaseConnectionLease(user.id, connection.id, 'other-run'))

    fakeState.fetchError = true
    await expect(run(syncIntegration(user.id, connection.id, env))).rejects.toThrow(
      'Proveedor caído.',
    )
    expect(await db(integrations.getConnection(user.id, connection.id))).toMatchObject({
      cursor: t2,
      lastAttemptStatus: 'failed',
      lastError: 'Proveedor caído.',
    })
    fakeState.fetchError = false

    const t3 = '2024-01-04T10:00:00.000Z'
    const t4 = '2024-01-05T10:00:00.000Z'
    fakeState.records = [
      compatible('ext-3', t3),
      compatible('ext-4', t4),
      compatible('ext-5', '2024-01-01T10:00:00.000Z'),
    ]
    testDb.sqlite.exec(
      "CREATE TRIGGER fail_ext4 BEFORE INSERT ON provider_operations WHEN NEW.external_id = 'ext-4' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
    )
    await expect(run(syncIntegration(user.id, connection.id, env))).rejects.toThrow('Reintenta')
    const partial = await db(integrations.getConnection(user.id, connection.id))
    expect(partial).toMatchObject({
      cursor: t2,
      lastAttemptStatus: 'failed',
      lastError: 'La sincronización se interrumpió. Reintenta: no se duplicará nada.',
    })
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(3)
    const failedLock = testDb.sqlite
      .prepare('SELECT lock_token FROM integration_connections WHERE id = ?')
      .get(connection.id) as { lock_token: string | null }
    expect(failedLock.lock_token).toBeNull()

    testDb.sqlite.exec('DROP TRIGGER fail_ext4')
    const resumed = await run(syncIntegration(user.id, connection.id, env))
    expect(resumed).toEqual({
      status: 'success',
      counts: { created: 2, updated: 0, unchanged: 1, skipped: 0 },
    })
    expect((await db(integrations.getConnection(user.id, connection.id)))?.cursor).toBe(t4)
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(5)

    const audit = await db(integrations.listIntegrationAudit(user.id, PROVIDER))
    expect(audit.map((event) => `${event.action}:${event.outcome}`)).toEqual(
      expect.arrayContaining(['sync:success', 'sync:failed']),
    )
    const serialized = JSON.stringify(audit)
    for (const forbidden of ['secret-token', 'ext-1', 'ext-3', 'ABC', '20.5'])
      expect(serialized).not.toContain(forbidden)
  })

  it('persiste incompatibles normalizados y los reintenta sin duplicar ni retroceder el cursor', async () => {
    const t1 = '2024-01-02T10:00:00.000Z'
    const t2 = '2024-01-03T10:00:00.000Z'
    const t3 = '2024-01-04T10:00:00.000Z'
    const { user, connection } = await configured()
    fakeState.records = [compatible('ext-1', t1), incompatible('ext-bad', t2)]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    const confirmed = await run(confirmIntegrationPreview(user.id, preview.id, []))
    expect(confirmed.counts).toEqual({ created: 1, updated: 0, unchanged: 0, skipped: 1 })
    expect(await db(integrations.getConnection(user.id, connection.id))).toMatchObject({
      cursor: t2,
      lastAttemptStatus: 'warning',
      lastCounts: { created: 1, updated: 0, unchanged: 0, skipped: 1 },
    })
    const bad = await db(
      integrations.findProviderOperationByExternalId(user.id, connection.id, 'ext-bad'),
    )
    expect(bad).toMatchObject({
      compatibility: 'incompatible',
      compatibilityReason: 'Solo se admiten compras y ventas.',
      executedAt: t2,
      amount: null,
      symbol: null,
    })

    const same = await run(syncIntegration(user.id, connection.id, env))
    expect(same).toEqual({
      status: 'warning',
      counts: { created: 0, updated: 0, unchanged: 1, skipped: 1 },
    })
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(2)

    fakeState.records = [compatible('ext-later', t3)]
    await run(syncIntegration(user.id, connection.id, env))
    expect((await db(integrations.getConnection(user.id, connection.id)))?.cursor).toBe(t3)

    fakeState.fetchInputs = []
    fakeState.records = [compatible('ext-bad', t2, { symbol: 'XYZ', amount: '21' })]
    const retried = await run(
      syncIntegration(user.id, connection.id, env, { retryIncompatible: true }),
    )
    expect(fakeState.fetchInputs.at(-1)?.from).toBeLessThanOrEqual(Date.parse(t2) - 1000)
    expect(retried).toEqual({
      status: 'success',
      counts: { created: 1, updated: 0, unchanged: 0, skipped: 0 },
    })
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(3)
    expect(
      await db(integrations.findProviderOperationByExternalId(user.id, connection.id, 'ext-bad')),
    ).toMatchObject({ compatibility: 'compatible', symbol: 'XYZ', amount: '21' })
    expect((await db(integrations.getConnection(user.id, connection.id)))?.cursor).toBe(t3)
  })

  it('gestiona configuración, vistas invalidadas, desconexión y cambios de solo lectura', async () => {
    const t1 = '2024-01-02T10:00:00.000Z'
    const { user, account, connection } = await configured()
    fakeState.records = [compatible('ext-1', t1)]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    await run(confirmIntegrationPreview(user.id, preview.id, []))

    const stalePreview = await run(previewIntegration(user.id, connection.id, env))
    const earlier = await run(
      configureIntegration(
        user.id,
        {
          provider: PROVIDER,
          connectionId: connection.id,
          accountId: account.id,
          settings: { startAt: START - 86_400_000 },
        },
        env,
      ),
    )
    expect(earlier).toMatchObject({ cursor: null, needsAttention: false })
    const changedPreview = await db(integrations.getPreview(user.id, stalePreview.id))
    expect(changedPreview?.connectionVersion).toBe(stalePreview.connectionVersion)
    await expect(run(confirmIntegrationPreview(user.id, stalePreview.id, []))).rejects.toThrow(
      'cambió',
    )

    const otherAccount = await db(
      accounts.create(user.id, { name: 'Otra', kind: 'cash', currency: 'EUR', openingBalance: 0 }),
    )
    await expect(
      run(
        configureIntegration(
          user.id,
          {
            provider: PROVIDER,
            connectionId: connection.id,
            accountId: otherAccount.id,
            settings: { startAt: START },
          },
          env,
        ),
      ),
    ).rejects.toThrow('cuenta vinculada')

    const localMovement = await db(
      transactions.create(user.id, {
        accountId: account.id,
        type: 'expense',
        date: '2024-01-02',
        amount: -20.5,
        currency: 'EUR',
      }),
    )
    await run(disconnectIntegration(user.id, connection.id))
    expect(await db(integrations.getConnection(user.id, connection.id))).toMatchObject({
      accountId: null,
      settings: null,
      cursor: null,
      lastSuccessAt: null,
      needsAttention: false,
    })
    expect(await db(credentials.getByProvider(user.id, PROVIDER, env))).toBeUndefined()
    expect(
      await db(integrations.listProviderOperationsByConnection(user.id, connection.id)),
    ).toHaveLength(1)
    expect((await movementsCount(user.id)).map((row) => row.id)).toContain(localMovement.id)
    const events = await db(integrations.listIntegrationAudit(user.id, PROVIDER))
    expect(events.at(-1)).toMatchObject({ action: 'disconnect', outcome: 'success' })
    const changes = await db(listChangesSince(user.id, 0))
    expect(changes.map((change) => change.entityType)).toEqual(
      expect.arrayContaining(['integrationConnection', 'providerOperation']),
    )
  })
})
