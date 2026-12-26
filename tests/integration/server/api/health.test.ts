import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onRequest } from '../../../../src/middleware'
import { GET } from '../../../../src/pages/api/health'
import { createTestDb, type TestDatabase } from '../setup'

let database: TestDatabase
vi.mock('../../../../src/db/client', () => ({ getDb: () => database.db }))

beforeEach(() => {
  database = createTestDb()
})
afterEach(() => {
  database.close()
})

async function health(env: Record<string, string> = {}) {
  const context = {
    request: new Request('http://127.0.0.1:4321/api/health'),
    locals: { runtimeEnv: env },
  } as unknown as Parameters<typeof onRequest>[0]
  return (await onRequest(context, async () => GET(context))) as Response
}

it('answers without a session, also during maintenance', async () => {
  expect((await health()).status).toBe(200)
  expect((await health({ MAINTENANCE_MODE: 'true' })).status).toBe(200)
})

it('reports a database it cannot read, without saying why', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  database.sqlite.exec('ALTER TABLE users RENAME TO broken')

  const response = await health()
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ status: 'error' })
})
