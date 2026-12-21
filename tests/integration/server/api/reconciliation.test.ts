import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as integrations from '../../../../src/db/repositories/integrations'
import * as market from '../../../../src/db/repositories/market'
import * as transactions from '../../../../src/db/repositories/transactions'
import { runWithDb } from '../../../../src/db/database'
import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import {
  reconcileProviderOperation,
  type ReconcileProviderOperationInput,
} from '../../../../src/lib/server/reconciliation/service'
import { createTestDb, type TestDatabase } from '../setup'
import { seedAccount, seedCategory, seedUser } from '../repositories/fixtures'

let currentDb: TestDatabase['db']

vi.mock('../../../../src/db/client', () => ({ getDb: () => currentDb }))

const PROVIDER = 'broker-falso'
const EMPTY_ENV = {}

function principalOf(userId: string): AuthPrincipal {
  return { userId, email: `${userId}@example.com`, provider: 'test', subject: userId }
}

describe('/api/integrations/reconciliation (#664)', () => {
  let testDb: TestDatabase
  let ownerId: string
  let otherId: string
  let transactionId: string
  let operationId: string

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    const owner = await seedUser(testDb.db, 'reconciliation-owner@example.com')
    const other = await seedUser(testDb.db, 'reconciliation-other@example.com')
    ownerId = owner.id
    otherId = other.id
    const account = await seedAccount(testDb.db, ownerId, {
      name: 'Inversión',
      kind: 'investment',
    })
    const category = await seedCategory(testDb.db, ownerId, {
      name: 'Inversión',
      kind: 'investment',
    })
    const instrument = await runWithDb(
      testDb.db,
      market.createInstrument({
        symbol: 'ABC',
        market: 'XETRA',
        type: 'etf',
        currency: 'EUR',
      }),
    )
    const connection = await runWithDb(
      testDb.db,
      integrations.createConnection(ownerId, { provider: PROVIDER, accountId: account.id }),
    )
    const manual = await runWithDb(
      testDb.db,
      transactions.create(ownerId, {
        accountId: account.id,
        categoryId: category.id,
        destinationAccountId: account.id,
        type: 'investment',
        date: '2026-03-12',
        description: 'Compra manual',
        amount: 101,
        currency: 'EUR',
        operation: {
          instrumentId: instrument.id,
          side: 'buy',
          units: 2,
          unitPrice: 50,
          fee: 1,
        },
      }),
    )
    transactionId = manual.id
    const input: ReconcileProviderOperationInput = {
      connectionId: connection.id,
      provider: PROVIDER,
      externalId: 'ext-review',
      executedAt: '2026-03-12T10:00:00.000Z',
      timeZone: 'Europe/Madrid',
      side: 'buy',
      instrumentId: instrument.id,
      symbol: 'ABC',
      quantity: '2',
      unitPrice: '50',
      fee: '1',
      amount: '101',
      currency: 'EUR',
    }
    const reviewed = await runWithDb(testDb.db, reconcileProviderOperation(ownerId, input))
    operationId = reviewed.operation!.id
  })

  afterEach(() => testDb.close())

  function locals(userId?: string) {
    return { principal: userId ? principalOf(userId) : undefined, runtimeEnv: EMPTY_ENV }
  }

  function request(body?: unknown): Request {
    return new Request('https://app.example/api/integrations/reconciliation', {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  }

  it('requires authentication', async () => {
    const { GET } = await import('../../../../src/pages/api/integrations/reconciliation')
    const response = await GET({ locals: locals() } as never)
    expect(response.status).toBe(401)
  })

  it('lists pending reviews with their candidates and resolves them through the common service', async () => {
    const { GET, POST } = await import('../../../../src/pages/api/integrations/reconciliation')
    const listed = await GET({ locals: locals(ownerId) } as never)
    expect(listed.status).toBe(200)
    const body = (await listed.json()) as {
      reviews: Array<{
        operation: { id: string; provider: string; compatibility: string; userId?: string }
        proposals: Array<{ kind: string; transactionId?: string }>
      }>
    }
    expect(body.reviews).toHaveLength(1)
    expect(body.reviews[0].operation).toMatchObject({
      id: operationId,
      provider: PROVIDER,
      compatibility: 'pending_review',
    })
    expect(body.reviews[0].operation).not.toHaveProperty('userId')
    expect(body.reviews[0].proposals).toMatchObject([{ kind: 'manualMovement', transactionId }])

    // Another user sees nothing and cannot resolve it.
    const stranger = await GET({ locals: locals(otherId) } as never)
    expect(((await stranger.json()) as { reviews: unknown[] }).reviews).toEqual([])
    const forbidden = await POST({
      locals: locals(otherId),
      request: request({
        action: 'resolve',
        operationId,
        decision: { kind: 'linkMovement', transactionId },
      }),
    } as never)
    expect(forbidden.status).toBe(409)

    const resolved = await POST({
      locals: locals(ownerId),
      request: request({
        action: 'resolve',
        operationId,
        decision: { kind: 'linkMovement', transactionId },
      }),
    } as never)
    expect(resolved.status).toBe(200)
    expect(await resolved.json()).toMatchObject({
      outcome: 'linked',
      operationId,
      transactionId,
    })
    const movements = await runWithDb(testDb.db, transactions.listByUser(ownerId))
    expect(movements).toHaveLength(1)
    expect(movements[0].id).toBe(transactionId)

    const after = await GET({ locals: locals(ownerId) } as never)
    expect(((await after.json()) as { reviews: unknown[] }).reviews).toEqual([])
  })

  it('rejects malformed resolution requests with 400', async () => {
    const { POST } = await import('../../../../src/pages/api/integrations/reconciliation')
    const response = await POST({
      locals: locals(ownerId),
      request: request({ action: 'resolve', operationId, decision: { kind: 'create' } }),
    } as never)
    expect(response.status).toBe(200)
    const invalid = await POST({
      locals: locals(ownerId),
      request: request({ action: 'resolve', operationId, decision: { kind: 'other' } }),
    } as never)
    expect(invalid.status).toBe(400)
  })
})
