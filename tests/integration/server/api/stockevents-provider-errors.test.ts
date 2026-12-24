import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import * as integrationCredentialsRepository from '../../../../src/db/repositories/integration-credentials'
import { runWithDb } from '../../../../src/db/database'
import { GET } from '../../../../src/pages/api/stockevents/watchlists'
import { seedUser } from '../repositories/fixtures'
import { createTestDb, type TestDatabase } from '../setup'

const env = { DATA_ENCRYPTION_KEY: 'jczGrUcJ9753I5noa+t5lM2U28P2WYQsgwABKiOwguQ=' }
let testDb: TestDatabase
let locals: unknown

vi.mock('../../../../src/db/client', () => ({ getDb: () => testDb.db }))

beforeEach(async () => {
  testDb = createTestDb()
  const user = await seedUser(testDb.db, 'stock-events@example.com')
  await runWithDb(
    testDb.db,
    integrationCredentialsRepository.create(
      user.id,
      { provider: 'stockevents', secret: 'se_live_revocada' },
      env,
    ),
  )
  locals = {
    runtimeEnv: env,
    principal: { userId: user.id, email: user.email, provider: 'test', subject: 'owner' },
  }
})
afterEach(() => {
  vi.unstubAllGlobals()
  testDb.close()
})

async function watchlistsWhenProviderAnswers(status: number) {
  vi.stubGlobal('fetch', async () =>
    Response.json({ error: { message: 'Texto del proveedor' } }, { status }),
  )
  const response = (await GET({ locals } as never)) as Response
  return { status: response.status, error: (await response.json()).error as string }
}

// Un 401 de nuestra API significa «tu sesión venció»: el del proveedor no puede salir tal cual.
it.each([401, 403])(
  'un %i de Stock Events pide revisar la clave, no volver a entrar',
  async (status) => {
    const answer = await watchlistsWhenProviderAnswers(status)

    expect(answer.status).toBe(422)
    expect(answer.error).toMatch(/revisa la clave de Stock Events/i)
  },
)

it.each([
  [400, 422],
  [429, 429],
  [500, 502],
])('un %i de Stock Events sale como %i con su explicación', async (provider, ours) => {
  expect(await watchlistsWhenProviderAnswers(provider)).toEqual({
    status: ours,
    error: 'Texto del proveedor',
  })
})
