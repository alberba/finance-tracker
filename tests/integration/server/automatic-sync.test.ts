import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'
import { createTestDb, type TestDatabase } from './setup'
import * as users from '../../../src/db/repositories/users'
import * as accounts from '../../../src/db/repositories/accounts'
import * as transactions from '../../../src/db/repositories/transactions'
import * as integrations from '../../../src/db/repositories/integrations'
import * as credentials from '../../../src/db/repositories/integration-credentials'
import * as market from '../../../src/db/repositories/market'
import { listChangesSince } from '../../../src/db/repositories/sync'
import { runWithDb } from '../../../src/db/database'
import { runServer } from '../../../src/lib/server/runtime'
import {
  AUTOMATIC_SYNC_FIRST_DELAY_MS,
  runAutomaticSyncPass,
  startAutomaticSync,
} from '../../../src/lib/server/integrations/automatic-sync'
import {
  configureIntegration,
  confirmIntegrationPreview,
  previewIntegration,
  syncIntegration,
} from '../../../src/lib/server/integrations/engine'
import { IntegrationCredentialError } from '../../../src/lib/server/integrations/errors'
import type { NormalizedExternalRecord } from '../../../src/lib/server/integrations/contract'
import { registerProviderAdapter } from '../../../src/lib/server/integrations/registry'
import {
  createFakeProviderAdapter,
  type FakeProviderController,
} from '../../fixtures/fake-provider-adapter'

const env = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }
const secret = JSON.stringify({ token: 'secret-token' })
const PASS_MS = 15 * 60_000

let testDb: TestDatabase

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2024-02-01T10:00:00.000Z') })
  testDb = createTestDb()
  await db(
    market.createInstrument({ symbol: 'ABC', market: 'XETRA', type: 'etf', currency: 'EUR' }),
  )
})
afterEach(() => {
  testDb.close()
  vi.useRealTimers()
})

const db = <A, E>(effect: Parameters<typeof runWithDb<A, E>>[1]) => runWithDb(testDb.db, effect)
const run = <A, E>(effect: Parameters<typeof runServer<A, E>>[1]) => runServer(testDb.db, effect)

/** The next automatic pass, a quarter of an hour later. */
async function nextPass() {
  vi.setSystemTime(Date.now() + PASS_MS)
  await run(runAutomaticSyncPass(env))
}

function broker(id: string): FakeProviderController {
  const fake = createFakeProviderAdapter({ id, acceptedToken: 'secret-token', overlapMs: 1000 })
  registerProviderAdapter(fake.adapter)
  return fake
}

function trade(
  externalId: string,
  executedAt = '2024-01-02T10:00:00.000Z',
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
  }
}

async function person(email: string) {
  const user = await db(users.create({ email }))
  const account = await db(
    accounts.create(user.id, { name: 'Cuenta', kind: 'cash', currency: 'EUR', openingBalance: 0 }),
  )
  await db(
    accounts.create(user.id, {
      name: 'Inversión',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  return { userId: user.id, accountId: account.id }
}

async function connect({ userId, accountId }: { userId: string; accountId: string }, id: string) {
  const connection = await run(
    configureIntegration(
      userId,
      {
        provider: id,
        accountId,
        settings: { startAt: Date.parse('2024-01-01T00:00:00.000Z') },
        credentialSecret: secret,
      },
      env,
    ),
  )
  return connection.id
}

/** A connection whose first import, with one trade, is complete. */
async function imported(fake: FakeProviderController, email = 'owner@example.com') {
  const owner = await person(email)
  const connectionId = await connect(owner, fake.adapter.id)
  fake.state.records = [trade('ext-1')]
  const preview = await run(previewIntegration(owner.userId, connectionId, env))
  await run(confirmIntegrationPreview(owner.userId, preview.id, []))
  fake.state.fetchInputs = []
  return { ...owner, connectionId }
}

const replaceKey = (fake: FakeProviderController, owner: Awaited<ReturnType<typeof imported>>) =>
  run(
    configureIntegration(
      owner.userId,
      {
        provider: fake.adapter.id,
        connectionId: owner.connectionId,
        accountId: owner.accountId,
        settings: { startAt: Date.parse('2024-01-01T00:00:00.000Z') },
        credentialSecret: secret,
      },
      env,
    ),
  )

const movements = async (userId: string) => (await db(transactions.listByUser(userId))).length
const stored = async ({ userId, connectionId }: { userId: string; connectionId: string }) =>
  (await db(integrations.getConnection(userId, connectionId)))!
const changes = (userId: string) => db(listChangesSince(userId, 0))
const audit = (userId: string) => db(integrations.listIntegrationAudit(userId))

describe('sincronización automática de integraciones', () => {
  it('importa un movimiento nuevo sin intervención y repetir la pasada no lo duplica', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    const changesBefore = (await changes(owner.userId)).length
    const auditBefore = (await audit(owner.userId)).length

    fake.state.records = [trade('ext-1'), trade('ext-2', '2024-01-03T10:00:00.000Z')]
    await nextPass()

    expect(await movements(owner.userId)).toBe(2)
    expect((await changes(owner.userId)).slice(changesBefore)).toContainEqual(
      expect.objectContaining({ entityType: 'integrationConnection', changeType: 'update' }),
    )
    expect((await audit(owner.userId)).slice(auditBefore)).toMatchObject([
      { action: 'credential_read', outcome: 'success', detail: { automatic: true } },
      { action: 'sync', outcome: 'success', detail: { created: 1, automatic: true } },
    ])

    await nextPass()
    expect(await movements(owner.userId)).toBe(2)
  })

  it('una pasada sin novedades solo mueve los instantes de la conexión', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    const changesBefore = await changes(owner.userId)
    const auditBefore = await audit(owner.userId)

    await nextPass()

    const now = new Date().toISOString()
    expect(await stored(owner)).toMatchObject({
      lastAttemptAt: now,
      lastSuccessAt: now,
      lastAttemptStatus: 'success',
      // What the last run with news brought, instead of zeros.
      lastCounts: { created: 1, updated: 0, unchanged: 0, skipped: 0 },
    })
    expect(await changes(owner.userId)).toEqual(changesBefore)
    expect(await audit(owner.userId)).toEqual(auditBefore)
  })

  it('una operación omitida nueva es novedad aunque la conexión ya tuviera otras', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    const omitted = (externalId: string): NormalizedExternalRecord => ({
      externalId,
      executedAt: '2024-01-02T10:00:00.000Z',
      compatibility: 'incompatible',
      compatibilityReason: 'Solo compras y ventas.',
    })
    fake.state.records = [omitted('bad-1')]
    await nextPass()
    const auditBefore = (await audit(owner.userId)).length

    fake.state.records = [omitted('bad-1'), omitted('bad-2')]
    await nextPass()
    expect((await audit(owner.userId)).slice(auditBefore)).toMatchObject([
      { action: 'credential_read' },
      { action: 'sync', outcome: 'warning', detail: { skipped: 2 } },
    ])

    await nextPass()
    expect(await audit(owner.userId)).toHaveLength(auditBefore + 2)
  })

  it.each<{
    title: string
    arrange: (owner: {
      userId: string
      accountId: string
      connectionId: string
    }) => Promise<unknown>
  }>([
    {
      title: 'sin la primera importación',
      arrange: ({ userId, connectionId }) =>
        db(integrations.updateConnection(userId, connectionId, { lastSuccessAt: null })),
    },
    {
      title: 'que requiere atención',
      arrange: ({ userId, connectionId }) =>
        db(integrations.updateConnection(userId, connectionId, { needsAttention: true })),
    },
    {
      title: 'sin cuenta vinculada',
      arrange: ({ userId, connectionId }) =>
        db(integrations.updateConnection(userId, connectionId, { accountId: null })),
    },
    {
      title: 'con la cuenta archivada',
      arrange: ({ userId, accountId }) =>
        db(accounts.update(userId, accountId, { isArchived: true })),
    },
    {
      title: 'restaurada sin credencial',
      arrange: ({ userId }) => db(credentials.removeByUser(userId)),
    },
    {
      title: 'de un proveedor sin registrar',
      arrange: async ({ connectionId }) => {
        testDb.sqlite
          .prepare("UPDATE integration_connections SET provider = 'gone' WHERE id = ?")
          .run(connectionId)
        testDb.sqlite.prepare("UPDATE integration_credentials SET provider = 'gone'").run()
      },
    },
  ])('salta una conexión $title sin anotar un intento', async ({ arrange }) => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    await arrange(owner)
    const before = await stored(owner)
    const auditBefore = await audit(owner.userId)
    const log = vi.spyOn(console, 'error')

    await nextPass()

    expect(fake.state.fetchInputs).toEqual([])
    expect(await stored(owner)).toEqual(before)
    expect(await audit(owner.userId)).toEqual(auditBefore)
    expect(log).not.toHaveBeenCalled()
  })

  it('el fallo de una conexión no impide sincronizar las siguientes ni las de otras personas', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failing = broker('auto-failing')
    const broken = broker('auto-broken')
    const healthy = broker('auto-healthy')
    const first = await imported(failing, 'first@example.com')
    await imported(broken, 'second@example.com')
    const third = await imported(healthy, 'third@example.com')
    failing.state.fetchFailure = { kind: 'timeout' }
    registerProviderAdapter({
      ...broken.adapter,
      fetchRange: () => Effect.die(new Error('fallo inesperado')),
    })
    healthy.state.records = [trade('ext-2', '2024-01-03T10:00:00.000Z')]

    await nextPass()

    expect(await stored(first)).toMatchObject({ lastAttemptStatus: 'failed' })
    expect(await movements(third.userId)).toBe(2)
    // Only the unexpected one is reported: the provider being down is not a bug.
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('no intenta una conexión que deja de poder sincronizarse mientras espera su turno', async () => {
    const first = broker('auto-first')
    const second = broker('auto-second')
    await imported(first, 'first@example.com')
    // The older connection goes first.
    vi.setSystemTime(Date.now() + 1000)
    const waiting = await imported(second, 'second@example.com')
    registerProviderAdapter({
      ...first.adapter,
      fetchRange: (input) =>
        Effect.promise(() => db(credentials.removeByUser(waiting.userId))).pipe(
          Effect.flatMap(() => first.adapter.fetchRange(input)),
        ),
    })

    await nextPass()

    expect(await stored(waiting)).toMatchObject({ lastAttemptStatus: 'success', lastError: null })
  })

  it('con la reserva ocupada se salta la conexión sin anotar un intento fallido', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    await db(
      integrations.acquireConnectionLease(
        owner.userId,
        owner.connectionId,
        'manual',
        Date.now(),
        2 * PASS_MS,
      ),
    )
    const before = await stored(owner)
    const auditBefore = await audit(owner.userId)
    const log = vi.spyOn(console, 'error')

    await nextPass()

    expect(fake.state.fetchInputs).toEqual([])
    expect(await stored(owner)).toEqual(before)
    expect(await audit(owner.userId)).toEqual(auditBefore)
    expect(log).not.toHaveBeenCalled()
  })

  it('un fallo repetido se audita una vez, se reintenta y la recuperación se publica', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    const auditBefore = (await audit(owner.userId)).length
    const recorded = async () =>
      (await audit(owner.userId))
        .slice(auditBefore)
        .filter((event) => event.action === 'sync')
        .map((event) => [event.outcome, event.detail])

    const changesBeforeFailing = (await changes(owner.userId)).length
    fake.state.fetchFailure = { kind: 'timeout', message: 'Tiempo agotado.' }
    await nextPass()
    await nextPass()
    expect(fake.state.fetchInputs).toHaveLength(2)
    expect(await recorded()).toEqual([['failed', { error: 'Tiempo agotado.', automatic: true }]])
    expect(await audit(owner.userId)).toHaveLength(auditBefore + 2)
    expect(await stored(owner)).toMatchObject({
      lastAttemptStatus: 'failed',
      lastAttemptAt: new Date().toISOString(),
    })

    fake.state.fetchFailure = { kind: 'provider', retryable: true, message: 'Proveedor caído.' }
    await nextPass()
    expect(await recorded()).toHaveLength(2)

    // Nothing to do about it: no device hears of it until it recovers.
    const changesBefore = (await changes(owner.userId)).length
    expect(changesBefore).toBe(changesBeforeFailing)
    fake.state.fetchFailure = null
    await nextPass()
    expect(await recorded()).toHaveLength(3)
    expect(await changes(owner.userId)).toHaveLength(changesBefore + 1)
  })

  it('un fallo interno repetido se notifica una vez con su causa, que no sale de los logs', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    fake.state.records = [trade('ext-2', '2024-01-03T10:00:00.000Z')]
    const breakDatabase = (reason: string) =>
      testDb.sqlite.exec(
        `CREATE TRIGGER broken BEFORE INSERT ON provider_operations
         BEGIN SELECT RAISE(ABORT, '${reason}'); END`,
      )
    const repair = () => testDb.sqlite.exec('DROP TRIGGER broken')
    const reported = () => log.mock.calls.map(([, error]) => (error as Error).message)

    breakDatabase('disco lleno')
    await nextPass()
    await nextPass()
    expect(reported()).toEqual(['disco lleno'])
    expect(JSON.stringify([await stored(owner), await audit(owner.userId)])).not.toContain('disco')

    repair()
    breakDatabase('otra causa')
    await nextPass()
    expect(reported()).toEqual(['disco lleno', 'otra causa'])

    // Once it recovers, the same failure is news again.
    repair()
    await nextPass()
    fake.state.records = [trade('ext-3', '2024-01-04T10:00:00.000Z')]
    breakDatabase('otra causa')
    await nextPass()
    expect(reported()).toHaveLength(3)
  })

  it('un fallo repetido se audita de nuevo si antes de fallar importó algo', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    testDb.sqlite.exec(
      `CREATE TRIGGER broken BEFORE INSERT ON provider_operations WHEN NEW.external_id = 'bad'
       BEGIN SELECT RAISE(ABORT, 'simulated'); END`,
    )
    const bad = trade('bad', '2024-01-05T10:00:00.000Z')
    const failures = async () =>
      (await audit(owner.userId)).filter((event) => event.outcome === 'failed').length

    fake.state.records = [bad]
    await nextPass()
    await nextPass()
    expect(await failures()).toBe(1)

    fake.state.records = [trade('ext-2', '2024-01-03T10:00:00.000Z'), bad]
    await nextPass()
    expect(await failures()).toBe(2)
  })

  it('con la clave rechazada no insiste hasta que se reemplaza, y un nuevo rechazo se audita', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    const changesBefore = (await changes(owner.userId)).length
    fake.state.fetchFailure = { kind: 'invalid_credentials' }
    await nextPass()
    await nextPass()
    expect(fake.state.fetchInputs).toHaveLength(1)
    expect(await stored(owner)).toMatchObject({ needsAttention: true })
    // A page already open learns of it from here.
    expect((await changes(owner.userId)).slice(changesBefore)).toMatchObject([
      { entityType: 'integrationConnection', changeType: 'update' },
    ])

    await replaceKey(fake, owner)
    await nextPass()
    expect(fake.state.fetchInputs).toHaveLength(2)
    expect(
      (await audit(owner.userId)).filter((event) => event.outcome === 'attention'),
    ).toHaveLength(2)
  })

  describe('si la clave cambia mientras se sincroniza con la anterior', () => {
    /** The provider answers after the person has saved another key. */
    const answerAfterNewKey = (
      fake: FakeProviderController,
      owner: Awaited<ReturnType<typeof imported>>,
    ) => {
      let pending = true
      registerProviderAdapter({
        ...fake.adapter,
        fetchRange: (input) =>
          Effect.promise(async () => {
            if (pending) await replaceKey(fake, owner)
            pending = false
          }).pipe(Effect.flatMap(() => fake.adapter.fetchRange(input))),
      })
    }
    const modes: Array<[string, (owner: { userId: string; connectionId: string }) => unknown]> = [
      ['automática', () => run(runAutomaticSyncPass(env))],
      [
        'manual',
        ({ userId, connectionId }) =>
          run(syncIntegration(userId, connectionId, env)).catch(() => {}),
      ],
    ]

    it.each(modes)('el rechazo tardío no detiene la conexión (%s)', async (_mode, sync) => {
      const fake = broker('auto-broker')
      const owner = await imported(fake)
      answerAfterNewKey(fake, owner)
      fake.state.fetchFailure = { kind: 'invalid_credentials' }

      await sync(owner)

      expect(await stored(owner)).toMatchObject({
        needsAttention: false,
        lastAttemptStatus: 'success',
        lastError: null,
      })
      fake.state.fetchFailure = null
      fake.state.records = [trade('ext-2', '2024-01-03T10:00:00.000Z')]
      await nextPass()
      expect(await movements(owner.userId)).toBe(2)
    })

    it.each(modes)(
      'el éxito tardío no tapa el rechazo de la clave nueva (%s)',
      async (_mode, sync) => {
        const fake = broker('auto-broker')
        const owner = await imported(fake)
        let previewing = false
        registerProviderAdapter({
          ...fake.adapter,
          fetchRange: (input) => {
            if (previewing)
              return Effect.fail(new IntegrationCredentialError({ message: 'Clave rechazada.' }))
            return Effect.promise(async () => {
              await replaceKey(fake, owner)
              previewing = true
              await run(previewIntegration(owner.userId, owner.connectionId, env)).catch(() => {})
            }).pipe(Effect.flatMap(() => fake.adapter.fetchRange(input)))
          },
        })

        await sync(owner)

        expect(await stored(owner)).toMatchObject({
          needsAttention: true,
          lastAttemptStatus: 'attention',
          lastError: 'Clave rechazada.',
        })
      },
    )

    it.each(modes)('el éxito tardío no da por probada la clave nueva (%s)', async (_mode, sync) => {
      const fake = broker('auto-broker')
      const owner = await imported(fake)
      fake.state.fetchFailure = { kind: 'invalid_credentials' }
      await nextPass()
      await replaceKey(fake, owner)
      fake.state.fetchFailure = null
      answerAfterNewKey(fake, owner)

      await sync(owner)
      expect(await stored(owner)).toMatchObject({ lastAttemptStatus: 'attention' })

      await nextPass()
      expect(await stored(owner)).toMatchObject({ lastAttemptStatus: 'success', lastError: null })
    })
  })

  it('la sincronización manual sin novedades sigue publicando y auditando', async () => {
    const fake = broker('auto-broker')
    const owner = await imported(fake)
    const changesBefore = (await changes(owner.userId)).length
    const auditBefore = (await audit(owner.userId)).length

    await run(syncIntegration(owner.userId, owner.connectionId, env))

    expect((await changes(owner.userId)).slice(changesBefore)).toMatchObject([
      { entityType: 'integrationConnection', changeType: 'update' },
    ])
    expect(
      (await audit(owner.userId)).slice(auditBefore).map(({ action, detail }) => [action, detail]),
    ).toEqual([
      ['credential_read', {}],
      ['sync', { created: 0, updated: 0, unchanged: 1, skipped: 0, retryIncompatible: false }],
    ])

    expect(await stored(owner)).toMatchObject({ lastCounts: { created: 0, unchanged: 1 } })

    fake.state.fetchFailure = { kind: 'timeout', message: 'Tiempo agotado.' }
    const failed = () => run(syncIntegration(owner.userId, owner.connectionId, env))
    await expect(failed()).rejects.toThrow('Tiempo agotado.')
    await expect(failed()).rejects.toThrow('Tiempo agotado.')
    expect((await audit(owner.userId)).filter((event) => event.outcome === 'failed')).toMatchObject(
      [{ detail: { error: 'Tiempo agotado.' } }, { detail: { error: 'Tiempo agotado.' } }],
    )
  })
})

describe('planificador de la sincronización automática', () => {
  let stop: (() => void) | undefined
  const start = (options: { env?: Record<string, string>; dev?: boolean } = {}) => {
    stop = startAutomaticSync({
      env: { ...env, ...options.env },
      dev: options.dev ?? false,
      db: () => testDb.db,
    })
  }
  const leases = () =>
    testDb.sqlite
      .prepare('SELECT id FROM integration_connections WHERE lock_token IS NOT NULL')
      .all()

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
      now: new Date('2024-02-01T10:00:00.000Z'),
    })
  })
  afterEach(() => stop?.())

  it('hace una pasada al poco de arrancar y otra cada 15 minutos, aunque se arranque dos veces', async () => {
    const fake = broker('auto-broker')
    await imported(fake)
    start()
    start()
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(AUTOMATIC_SYNC_FIRST_DELAY_MS)
    await vi.waitFor(() => expect(fake.state.fetchInputs).toHaveLength(1))
    await vi.waitFor(() => expect(leases()).toEqual([]))
    await vi.advanceTimersByTimeAsync(PASS_MS / 2)
    expect(fake.state.fetchInputs).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PASS_MS / 2)
    await vi.waitFor(() => expect(fake.state.fetchInputs).toHaveLength(2))
  })

  it('no empieza una pasada mientras la anterior sigue en marcha', async () => {
    const slow = broker('auto-slow')
    await imported(slow)
    let finish = () => {}
    const pending = new Promise<void>((resolve) => (finish = resolve))
    let reads = 0
    registerProviderAdapter({
      ...slow.adapter,
      fetchRange: (input) =>
        Effect.promise(() => {
          reads++
          return pending
        }).pipe(Effect.flatMap(() => slow.adapter.fetchRange(input))),
    })
    start()

    await vi.advanceTimersByTimeAsync(AUTOMATIC_SYNC_FIRST_DELAY_MS)
    await vi.waitFor(() => expect(reads).toBe(1))
    // By then the lease has expired: only the scheduler keeps a second pass out.
    await vi.advanceTimersByTimeAsync(PASS_MS)
    for (let turn = 0; turn < 100; turn++) await new Promise((resolve) => setImmediate(resolve))
    expect(reads).toBe(1)

    finish()
    await vi.waitFor(() => expect(leases()).toEqual([]))
    await vi.advanceTimersByTimeAsync(PASS_MS)
    await vi.waitFor(() => expect(reads).toBe(2))
  })

  it.each<{ title: string; options: Parameters<typeof start>[0] }>([
    { title: 'en mantenimiento', options: { env: { MAINTENANCE_MODE: 'true' } } },
    { title: 'con identidades de prueba', options: { env: { TEST_AUTH_ENABLED: 'true' } } },
    { title: 'en desarrollo', options: { dev: true } },
  ])('no arranca $title', async ({ options }) => {
    start(options)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('un fallo de la base se notifica y no impide la pasada siguiente', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fake = broker('auto-broker')
    await imported(fake)
    testDb.sqlite.exec('ALTER TABLE integration_credentials RENAME TO away')
    start()
    await vi.advanceTimersByTimeAsync(AUTOMATIC_SYNC_FIRST_DELAY_MS)
    await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(1))

    testDb.sqlite.exec('ALTER TABLE away RENAME TO integration_credentials')
    await vi.advanceTimersByTimeAsync(PASS_MS)
    await vi.waitFor(() => expect(fake.state.fetchInputs).toHaveLength(1))
  })
})
