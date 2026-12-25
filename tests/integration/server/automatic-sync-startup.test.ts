import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as accounts from '../../../src/db/repositories/accounts'
import * as transactions from '../../../src/db/repositories/transactions'
import * as users from '../../../src/db/repositories/users'
import { getDb } from '../../../src/db/client'
import { runWithDb } from '../../../src/db/database'
import {
  configureBitvavo,
  confirmBitvavo,
  previewBitvavo,
} from '../../../src/lib/server/bitvavo/import'
import { runServer } from '../../../src/lib/server/runtime'
import { onRequest } from '../../../src/middleware'
import fixture from '../../unit/fixtures/bitvavo-real-sanitized.json'
import { createTestDb } from './setup'

// The process opens one database at `SQLITE_PATH`, so the path is set before anything can open it.
const directory = await vi.hoisted(async () => {
  const [{ mkdtempSync }, { tmpdir }] = await Promise.all([import('node:fs'), import('node:os')])
  return mkdtempSync(`${tmpdir()}/automatic-sync-`)
})

const env = {
  DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)),
  BETTER_AUTH_URL: 'https://app.example.test',
}
const [purchase, sale] = fixture.transactions

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(directory, { recursive: true, force: true })
})

const history = (items: unknown[]): typeof fetch =>
  vi.fn(async () => Response.json({ items, currentPage: 1, totalPages: 1 }))

it('tras la primera petición a /login, el servidor importa solo lo nuevo de un proveedor real', async () => {
  const path = join(directory, 'finance.sqlite')
  const empty = createTestDb()
  writeFileSync(path, empty.sqlite.serialize())
  empty.close()
  vi.stubEnv('SQLITE_PATH', path)
  vi.stubEnv('DEV', false)

  const db = getDb()

  const user = await runWithDb(db, users.create({ email: 'owner@example.com' }))
  const [account] = await Promise.all(
    (['cash', 'investment'] as const).map((kind) =>
      runWithDb(
        db,
        accounts.create(user.id, { name: kind, kind, currency: 'EUR', openingBalance: 0 }),
      ),
    ),
  )
  const connection = {
    apiKey: 'key',
    apiSecret: 'secret',
    accountId: account.id,
    startDate: '2019-01-01',
    timeZone: 'Europe/Madrid',
  }
  const first = history([purchase])
  await runServer(db, configureBitvavo(user.id, env, connection), first)
  const preview = await runServer(db, previewBitvavo(user.id, env), first)
  await runServer(db, confirmBitvavo(user.id, preview.id, []))

  vi.stubGlobal('fetch', history([purchase, sale]))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  await onRequest(
    {
      request: new Request('https://app.example.test/login'),
      locals: { runtimeEnv: env },
    } as unknown as Parameters<typeof onRequest>[0],
    async () => new Response('ok'),
  )
  await vi.advanceTimersByTimeAsync(60_000)

  await vi.waitFor(async () =>
    expect(await runWithDb(db, transactions.listByUser(user.id))).toHaveLength(2),
  )
})
