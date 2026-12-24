import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import { createTestDb, type TestDatabase } from '../setup'
import { seedAccount, seedCategory, seedUser } from '../repositories/fixtures'
import * as pendingMovementsRepository from '../../../../src/db/repositories/pending-movements'
import { applySyncBatch } from '../../../../src/lib/server/sync/apply-command'
import * as syncRepository from '../../../../src/db/repositories/sync'
import { runWithDb } from '../../../../src/db/database'

let currentDb: TestDatabase['db']
vi.mock('../../../../src/db/client', () => ({
  getDb: () => currentDb,
}))

describe('GET /api/changes', () => {
  let testDb: TestDatabase
  let principal: AuthPrincipal

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    const user = await seedUser(testDb.db, 'changes-user@example.com')
    principal = {
      userId: user.id,
      email: user.email,
      provider: 'better-auth',
      subject: 'sub-1',
    }
  })

  afterEach(() => {
    testDb.close()
  })

  it('returns 401 without a principal', async () => {
    const { GET } = await import('../../../../src/pages/api/changes')
    const response = await GET({
      request: new Request('https://example.test/api/changes?since=0'),
      locals: {},
    } as never)
    expect(response.status).toBe(401)
  })

  it('walks sync_changes with revision > since', async () => {
    await runWithDb(
      testDb.db,
      applySyncBatch(principal.userId, [
        {
          commandId: 'cmd-1',
          action: 'create',
          entityType: 'category',
          data: { name: 'Ocio', kind: 'expense' },
        },
      ]),
    )
    await runWithDb(
      testDb.db,
      applySyncBatch(principal.userId, [
        {
          commandId: 'cmd-2',
          action: 'create',
          entityType: 'category',
          data: { name: 'Transporte', kind: 'expense' },
        },
      ]),
    )

    const { GET } = await import('../../../../src/pages/api/changes')
    const response = await GET({
      request: new Request('https://example.test/api/changes?since=1'),
      locals: { principal },
    } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.changes).toHaveLength(1)
    expect(body.revision).toBe(2)
  })

  it('orders changes by revision even when they were written out of order', async () => {
    await runWithDb(
      testDb.db,
      syncRepository.createChange(principal.userId, {
        revision: 2,
        entityType: 'category',
        entityId: 'second',
        changeType: 'create',
        payload: JSON.stringify({ id: 'second' }),
      }),
    )
    await runWithDb(
      testDb.db,
      syncRepository.createChange(principal.userId, {
        revision: 1,
        entityType: 'category',
        entityId: 'first',
        changeType: 'create',
        payload: JSON.stringify({ id: 'first' }),
      }),
    )

    const { GET } = await import('../../../../src/pages/api/changes')
    const response = await GET({
      request: new Request('https://example.test/api/changes?since=0'),
      locals: { principal },
    } as never)
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.changes.map((change: { revision: number }) => change.revision)).toEqual([1, 2])
  })

  it('borrar un movimiento publica una sola vez, en su misma revisión, la ocurrencia que reabre', async () => {
    const { userId } = principal
    const account = await seedAccount(testDb.db, userId)
    const category = await seedCategory(testDb.db, userId)
    const template = {
      accountId: account.id,
      categoryId: category.id,
      type: 'expense',
      amount: 900,
      currency: 'EUR',
    }
    const seeded = await runWithDb(
      testDb.db,
      applySyncBatch(userId, [
        {
          commandId: 'rule',
          action: 'create',
          entityType: 'recurringRule',
          data: { ...template, id: 'rent', name: 'Alquiler', frequency: 'monthly' },
        },
        {
          commandId: 'movement',
          action: 'create',
          entityType: 'transaction',
          data: { ...template, id: 'paid', date: '2026-02-01', amount: -900 },
        },
        {
          commandId: 'occurrence',
          action: 'create',
          entityType: 'pendingMovement',
          data: {
            ...template,
            id: 'february',
            recurringRuleId: 'rent',
            dueDate: '2026-02-01',
            transactionId: 'paid',
            status: 'confirmed',
          },
        },
      ]),
    )
    expect(seeded.results.map((result) => result.status)).toEqual(['applied', 'applied', 'applied'])

    const remove = {
      commandId: 'remove-movement',
      action: 'remove' as const,
      entityType: 'transaction' as const,
      entityId: 'paid',
      baseVersion: 1,
    }
    await runWithDb(testDb.db, applySyncBatch(userId, [remove]))
    await runWithDb(testDb.db, applySyncBatch(userId, [remove]))

    const { GET } = await import('../../../../src/pages/api/changes')
    const response = await GET({
      request: new Request(`https://example.test/api/changes?since=${seeded.revision}`),
      locals: { principal },
    } as never)
    const body = (await response.json()) as {
      revision: number
      changes: Array<Record<string, unknown> & { payload: string | null }>
    }
    const stored = await runWithDb(testDb.db, pendingMovementsRepository.get(userId, 'february'))
    expect(stored).toMatchObject({ status: 'pending', transactionId: null, version: 2 })
    expect(
      body.changes.map(({ entityType, entityId, changeType, revision, payload }) => ({
        entityType,
        entityId,
        changeType,
        revision,
        payload: payload && JSON.parse(payload),
      })),
    ).toEqual([
      {
        entityType: 'pendingMovement',
        entityId: 'february',
        changeType: 'update',
        revision: seeded.revision + 1,
        payload: stored,
      },
      {
        entityType: 'transaction',
        entityId: 'paid',
        changeType: 'remove',
        revision: seeded.revision + 1,
        payload: null,
      },
    ])
    expect(body.revision).toBe(seeded.revision + 1)
  })

  it.each(['1.5', '-1'])('returns 400 for a non-integer or negative since=%s', async (since) => {
    const { GET } = await import('../../../../src/pages/api/changes')
    const response = await GET({
      request: new Request(`https://example.test/api/changes?since=${since}`),
      locals: { principal },
    } as never)
    expect(response.status).toBe(400)
  })
})
