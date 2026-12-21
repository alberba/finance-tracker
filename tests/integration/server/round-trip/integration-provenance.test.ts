import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import * as accountsRepository from '../../../../src/db/repositories/accounts'
import * as integrationsRepository from '../../../../src/db/repositories/integrations'
import * as integrationCredentialsRepository from '../../../../src/db/repositories/integration-credentials'
import * as marketRepository from '../../../../src/db/repositories/market'
import * as transactionsRepository from '../../../../src/db/repositories/transactions'
import { runWithDb } from '../../../../src/db/database'
import { buildBootstrapPayload } from '../../../../src/lib/server/bootstrap-payload'
import {
  applyRemoteChanges,
  emptyReadModel,
  parseSyncBootstrap,
} from '../../../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../../../src/lib/client/state-projection'
import { recordReadOnlyChanges } from '../../../../src/lib/server/sync/read-only-changes'
import { listChangesSince } from '../../../../src/db/repositories/sync'
import { createTestDb, type TestDatabase } from '../setup'
import { seedUser } from '../repositories/fixtures'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({
  getDb: () => currentDb,
}))

const LINKED_AT = '2026-06-15T10:00:00.000Z'
const ENCRYPTION_ENV = { DATA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') }

function principalFor(user: { id: string; email: string }): AuthPrincipal {
  return { userId: user.id, email: user.email, provider: 'better-auth', subject: user.id }
}

function postJson(url: string, body: unknown): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function seedProvenance(userId: string) {
  const account = await runWithDb(
    currentDb,
    accountsRepository.create(userId, {
      name: 'Cuenta genérica',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const instrument = await runWithDb(
    currentDb,
    marketRepository.createInstrument({
      symbol: 'GEN',
      market: 'XETRA',
      type: 'etf',
      currency: 'EUR',
    }),
  )
  const connection = await runWithDb(
    currentDb,
    integrationsRepository.createConnection(userId, {
      provider: 'broker-generico',
      accountId: account.id,
      cursor: 'cursor-7',
      lastAttemptAt: '2026-06-14T10:00:00.000Z',
      lastAttemptStatus: 'warning',
      lastError: 'Una operación omitida.',
      lastSuccessAt: '2026-06-13T10:00:00.000Z',
      lastCounts: { created: 1, updated: 2, unchanged: 3, skipped: 1 },
      needsAttention: true,
    }),
  )
  const operation = await runWithDb(
    currentDb,
    integrationsRepository.createProviderOperation(userId, {
      connectionId: connection.id,
      provider: connection.provider,
      externalId: 'ext-100',
      executedAt: '2026-06-14T09:30:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: instrument.id,
      symbol: 'GEN',
      quantity: '2.5000',
      unitPrice: '0.0000123400',
      fee: '0.02789334395',
      amount: '31.3500',
      currency: 'EUR',
      compatibility: 'compatible',
    }),
  )
  const transaction = await runWithDb(
    currentDb,
    transactionsRepository.create(userId, {
      accountId: account.id,
      destinationAccountId: account.id,
      type: 'investment',
      date: '2026-06-14',
      description: 'Compra genérica',
      amount: -31.35,
      currency: 'EUR',
      operation: {
        instrumentId: instrument.id,
        side: 'buy',
        units: 2.5,
        unitPrice: 12.34,
        fee: 0.03,
      },
    }),
  )
  const link = await runWithDb(
    currentDb,
    integrationsRepository.createMovementLink(userId, {
      provider: connection.provider,
      connectionId: connection.id,
      providerOperationId: operation.id,
      transactionId: transaction.id,
      role: 'mirror',
      reason: 'Enlace de prueba',
      confidence: 'high',
      linkedAt: LINKED_AT,
    }),
  )
  return { account, instrument, connection, operation, transaction, link }
}

describe('procedencia genérica de integraciones (#659)', () => {
  let testDb: TestDatabase
  let user: { id: string; email: string }
  let principal: AuthPrincipal

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    user = await seedUser(testDb.db, 'integration-provenance@example.com')
    principal = principalFor(user)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    testDb.close()
  })

  it('bootstrap y proyección exponen la procedencia genérica sin campos internos', async () => {
    const seeded = await seedProvenance(user.id)
    const payload = await runWithDb(testDb.db, buildBootstrapPayload(user.id))
    const parsed = parseSyncBootstrap(payload)
    const state = projectSyncState(parsed)

    expect(payload.integrationConnections).toHaveLength(1)
    expect(payload.providerOperations).toHaveLength(1)
    expect(payload.movementLinks).toHaveLength(1)
    expect(parsed.integrationConnections[0]).not.toHaveProperty('lockToken')
    expect(parsed.integrationConnections[0]).not.toHaveProperty('lockUntil')
    expect(parsed.providerOperations[0]).toMatchObject({
      externalId: 'ext-100',
      quantity: '2.5',
      unitPrice: '0.00001234',
      fee: '0.02789334395',
      amount: '31.35',
    })
    expect(state.transactions[0].provenance).toEqual({
      provider: 'broker-generico',
      connectionId: seeded.connection.id,
      providerOperationId: seeded.operation.id,
      externalId: 'ext-100',
      role: 'mirror',
      reason: 'Enlace de prueba',
      confidence: 'high',
      linkedAt: LINKED_AT,
      compatibility: 'compatible',
      recurring: false,
    })

    const other = await seedUser(testDb.db, 'integration-provenance-other@example.com')
    const otherParsed = parseSyncBootstrap(
      await runWithDb(testDb.db, buildBootstrapPayload(other.id)),
    )
    expect(otherParsed.integrationConnections).toEqual([])
    expect(otherParsed.providerOperations).toEqual([])
    expect(otherParsed.movementLinks).toEqual([])
    expect(projectSyncState(otherParsed).transactions).toEqual([])
  })

  it('propaga altas, cambios y bajas de solo lectura por el log de cambios sin comandos', async () => {
    const seeded = await seedProvenance(user.id)
    const revision = await runWithDb(
      testDb.db,
      recordReadOnlyChanges(user.id, [
        {
          entityType: 'integrationConnection',
          entityId: seeded.connection.id,
          changeType: 'create',
          payload: seeded.connection,
        },
        {
          entityType: 'providerOperation',
          entityId: seeded.operation.id,
          changeType: 'create',
          payload: seeded.operation,
        },
        {
          entityType: 'movementLink',
          entityId: seeded.link.id,
          changeType: 'create',
          payload: seeded.link,
        },
      ]),
    )
    expect(revision).toBe(1)
    const changes = await runWithDb(testDb.db, listChangesSince(user.id, 0))
    expect(changes.map((change) => change.entityType)).toEqual([
      'integrationConnection',
      'providerOperation',
      'movementLink',
    ])
    const applied = applyRemoteChanges(emptyReadModel(), changes, revision)
    expect(applied.integrationConnections).toHaveLength(1)
    expect(applied.providerOperations[0].externalId).toBe('ext-100')
    expect(applied.movementLinks[0].transactionId).toBe(seeded.transaction.id)

    const updatedOperation = await runWithDb(
      testDb.db,
      integrationsRepository.updateProviderOperation(user.id, seeded.operation.id, {
        compatibility: 'pending_review',
        compatibilityReason: 'Coincidencia dudosa.',
      }),
    )
    await runWithDb(
      testDb.db,
      recordReadOnlyChanges(user.id, [
        {
          entityType: 'providerOperation',
          entityId: seeded.operation.id,
          changeType: 'update',
          payload: updatedOperation,
        },
      ]),
    )
    const nextChanges = await runWithDb(testDb.db, listChangesSince(user.id, revision))
    const nextApplied = applyRemoteChanges(applied, nextChanges, revision + 1)
    expect(nextApplied.providerOperations[0]).toMatchObject({
      id: seeded.operation.id,
      compatibility: 'pending_review',
      compatibilityReason: 'Coincidencia dudosa.',
      version: 2,
    })

    await runWithDb(
      testDb.db,
      recordReadOnlyChanges(user.id, [
        {
          entityType: 'movementLink',
          entityId: seeded.link.id,
          changeType: 'remove',
        },
      ]),
    )
    const removal = await runWithDb(testDb.db, listChangesSince(user.id, revision + 1))
    const afterRemove = applyRemoteChanges(nextApplied, removal, revision + 2)
    expect(afterRemove.movementLinks).toEqual([])
    expect(afterRemove.providerOperations).toHaveLength(1)

    const { POST } = await import('../../../../src/pages/api/sync')
    const response = await POST({
      request: postJson('https://example.test/api/sync', {
        commands: [
          {
            commandId: 'client-cannot-write-provider-op',
            action: 'create',
            entityType: 'providerOperation',
            data: { externalId: 'forbidden' },
          },
        ],
      }),
      locals: { principal },
    } as never)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'Payload de sync inválido.' })
    expect(
      await runWithDb(testDb.db, integrationsRepository.listProviderOperationsByUser(user.id)),
    ).toHaveLength(1)
  })

  it('exportar → importar → exportar conserva registros y vínculos con decimales exactos', async () => {
    const seeded = await seedProvenance(user.id)
    const { GET: exportGET } = await import('../../../../src/pages/api/data/export')
    const exported = (await (await exportGET({ locals: { principal } } as never)).json()) as Record<
      string,
      unknown
    >

    const target = await seedUser(testDb.db, 'integration-provenance-target@example.com')
    const targetPrincipal = principalFor(target)
    const { POST: importPOST } = await import('../../../../src/pages/api/data/import')
    const url = new URL('https://example.test/api/data/import?mode=replace')
    const importResponse = await importPOST({
      request: postJson(url.href, exported),
      locals: { principal: targetPrincipal },
      url,
    } as never)
    expect(importResponse.status).toBe(200)
    const importBody = (await importResponse.json()) as { skipped: Record<string, number> }
    expect(importBody.skipped).toEqual({})

    const restored = (await (
      await exportGET({ locals: { principal: targetPrincipal } } as never)
    ).json()) as {
      integrationConnections: Array<Record<string, unknown>>
      providerOperations: Array<Record<string, unknown>>
      movementLinks: Array<Record<string, unknown>>
      transactions: Array<Record<string, unknown>>
    }

    expect(restored.integrationConnections).toHaveLength(1)
    expect(restored.providerOperations).toHaveLength(1)
    expect(restored.movementLinks).toHaveLength(1)
    const restoredConnection = restored.integrationConnections[0]
    const restoredOperation = restored.providerOperations[0]
    const restoredLink = restored.movementLinks[0]
    expect(restoredConnection.id).not.toBe(seeded.connection.id)
    expect(restoredConnection).toMatchObject({
      provider: 'broker-generico',
      cursor: 'cursor-7',
      lastAttemptAt: '2026-06-14T10:00:00.000Z',
      lastAttemptStatus: 'warning',
      lastError: 'Una operación omitida.',
      lastSuccessAt: '2026-06-13T10:00:00.000Z',
      lastCounts: { created: 1, updated: 2, unchanged: 3, skipped: 1 },
      needsAttention: true,
    })
    expect(restoredConnection).not.toHaveProperty('lockToken')
    expect(restoredOperation).toMatchObject({
      connectionId: restoredConnection.id,
      provider: 'broker-generico',
      externalId: 'ext-100',
      executedAt: '2026-06-14T09:30:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      symbol: 'GEN',
      quantity: '2.5',
      unitPrice: '0.00001234',
      fee: '0.02789334395',
      amount: '31.35',
      currency: 'EUR',
      compatibility: 'compatible',
    })
    expect(restoredOperation.id).not.toBe(seeded.operation.id)
    expect(restoredOperation.instrumentId).toBe(seeded.instrument.id)
    expect(restoredLink).toMatchObject({
      provider: 'broker-generico',
      connectionId: restoredConnection.id,
      providerOperationId: restoredOperation.id,
      role: 'mirror',
      reason: 'Enlace de prueba',
      confidence: 'high',
      linkedAt: LINKED_AT,
    })
    expect(restoredLink.transactionId).not.toBe(seeded.transaction.id)
    expect(
      restored.transactions.some((transaction) => transaction.id === restoredLink.transactionId),
    ).toBe(true)
    expect(restoredLink.id).not.toBe(seeded.link.id)
  })

  it('wipe/reset elimina las entidades genéricas y conserva las credenciales', async () => {
    await seedProvenance(user.id)
    const credential = await runWithDb(
      testDb.db,
      integrationCredentialsRepository.create(
        user.id,
        { provider: 'broker-generico', secret: 'secreto-de-la-conexion' },
        ENCRYPTION_ENV,
      ),
    )
    const { POST } = await import('../../../../src/pages/api/state/reset')
    const response = await POST({
      request: postJson('https://example.test/api/state/reset', {}),
      locals: { principal },
    } as never)
    expect(response.status).toBe(200)

    expect(
      await runWithDb(testDb.db, integrationsRepository.listConnectionsByUser(user.id)),
    ).toEqual([])
    expect(
      await runWithDb(testDb.db, integrationsRepository.listProviderOperationsByUser(user.id)),
    ).toEqual([])
    expect(
      await runWithDb(testDb.db, integrationsRepository.listMovementLinksByUser(user.id)),
    ).toEqual([])
    expect(await runWithDb(testDb.db, transactionsRepository.listByUser(user.id))).toEqual([])
    expect(
      await runWithDb(
        testDb.db,
        integrationCredentialsRepository.getByProvider(user.id, 'broker-generico', ENCRYPTION_ENV),
      ),
    ).toMatchObject({ id: credential.id, provider: 'broker-generico' })
  })
})
