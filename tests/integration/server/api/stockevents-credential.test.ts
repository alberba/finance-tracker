import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthPrincipal } from '../../../../src/lib/server/auth/principal'
import * as integrationCredentialsRepository from '../../../../src/db/repositories/integration-credentials'
import { createTestDb, type TestDatabase } from '../setup'
import { seedUser } from '../repositories/fixtures'
import { runWithDb } from '../../../../src/db/database'

const ENCRYPTION_KEY = 'jczGrUcJ9753I5noa+t5lM2U28P2WYQsgwABKiOwguQ='
let currentDb: TestDatabase['db']

vi.mock('../../../../src/db/client', () => ({ getDb: () => currentDb }))

function request(method: 'PUT' | 'DELETE', apiKey?: string): Request {
  return new Request('https://app.example/api/integrations/stockevents', {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(apiKey === undefined ? {} : { body: JSON.stringify({ apiKey }) }),
  })
}

function locals(principal?: AuthPrincipal) {
  return {
    principal,
    runtimeEnv: { DATA_ENCRYPTION_KEY: ENCRYPTION_KEY },
  }
}

describe('/api/integrations/stockevents', () => {
  let testDb: TestDatabase
  let owner: AuthPrincipal
  let otherUser: AuthPrincipal

  beforeEach(async () => {
    testDb = createTestDb()
    currentDb = testDb.db
    const ownerRow = await seedUser(testDb.db, 'credential-owner@example.com')
    const otherRow = await seedUser(testDb.db, 'credential-other@example.com')
    owner = {
      userId: ownerRow.id,
      email: ownerRow.email,
      provider: 'test',
      subject: 'owner',
    }
    otherUser = {
      userId: otherRow.id,
      email: otherRow.email,
      provider: 'test',
      subject: 'other',
    }
  })

  afterEach(() => testDb.close())

  it('una clave nueva vuelve a poner en cola lo que rechazó la anterior, y solo lo suyo', async () => {
    const { PUT } = await import('../../../../src/pages/api/integrations/stockevents')
    const insert = testDb.sqlite.prepare(
      `INSERT INTO stockevents_deliveries (id, user_id, transaction_id, idempotency_key, status, last_error, attempts, next_attempt_at, created_at, updated_at)
       VALUES (?, ?, ?, 'k', 'failed', ?, 1, 0, '', '')`,
    )
    insert.run('clave', owner.userId, 'm1', 'key-rejected')
    insert.run('contenido', owner.userId, 'm2', 'rejected')
    insert.run('ajena', otherUser.userId, 'm1', 'key-rejected')

    await PUT({ request: request('PUT', 'clave-nueva'), locals: locals(owner) } as never)

    expect(
      testDb.sqlite
        .prepare("SELECT id FROM stockevents_deliveries WHERE status = 'pending'")
        .pluck()
        .all(),
    ).toEqual(['clave'])
  })

  it('requires an authenticated principal', async () => {
    const { GET } = await import('../../../../src/pages/api/integrations/stockevents')
    const response = await GET({ locals: locals() } as never)
    expect(response.status).toBe(401)
  })

  it('stores the key encrypted, never returns it, and isolates status by user', async () => {
    const { GET, PUT } = await import('../../../../src/pages/api/integrations/stockevents')
    const saved = await PUT({
      request: request('PUT', 'se_live_private_value'),
      locals: locals(owner),
    } as never)
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ configured: true, maskedKey: 'se_live_••••lue' })

    const raw = testDb.sqlite
      .prepare('SELECT ciphertext FROM integration_credentials WHERE user_id = ?')
      .get(owner.userId) as { ciphertext: string }
    expect(raw.ciphertext).not.toContain('se_live_private_value')

    const ownerStatus = await GET({ locals: locals(owner) } as never)
    expect(ownerStatus.headers.get('Cache-Control')).toBe('no-store')
    expect(await ownerStatus.json()).toEqual({ configured: true, maskedKey: 'se_live_••••lue' })
    const otherStatus = await GET({ locals: locals(otherUser) } as never)
    expect(await otherStatus.json()).toEqual({ configured: false })
  })

  it("deletes only the authenticated user's credential", async () => {
    const { DELETE, GET, PUT } = await import('../../../../src/pages/api/integrations/stockevents')
    await PUT({ request: request('PUT', 'se_live_private_value'), locals: locals(owner) } as never)

    const removed = await DELETE({ request: request('DELETE'), locals: locals(owner) } as never)
    expect(await removed.json()).toEqual({ configured: false })
    const status = await GET({ locals: locals(owner) } as never)
    expect(await status.json()).toEqual({ configured: false })
  })

  it('keeps the key the user just typed when the credential changed after the read (audit §6.1)', async () => {
    const { PUT } = await import('../../../../src/pages/api/integrations/stockevents')
    await PUT({ request: request('PUT', 'se_first'), locals: locals(owner) } as never)

    const row = testDb.sqlite
      .prepare('SELECT id FROM integration_credentials WHERE user_id = ?')
      .get(owner.userId) as { id: string }
    // Another writer rotates the credential between this request's read and its write.
    testDb.sqlite
      .prepare('UPDATE integration_credentials SET version = version + 1 WHERE id = ?')
      .run(row.id)

    const rotated = await PUT({
      request: request('PUT', 'se_second'),
      locals: locals(owner),
    } as never)
    expect(rotated.status).toBe(200)

    const stored = await runWithDb(
      testDb.db,
      integrationCredentialsRepository.getByProvider(owner.userId, 'stockevents', {
        DATA_ENCRYPTION_KEY: ENCRYPTION_KEY,
      }),
    )
    expect(stored?.secret).toBe('se_second')
    expect(stored?.version).toBe(3)
  })
})
