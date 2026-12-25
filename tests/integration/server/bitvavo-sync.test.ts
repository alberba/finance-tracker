import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDb, type ExecutedStatement, type TestDatabase } from './setup'
import * as users from '../../../src/db/repositories/users'
import * as accounts from '../../../src/db/repositories/accounts'
import * as transactions from '../../../src/db/repositories/transactions'
import * as market from '../../../src/db/repositories/market'
import * as credentials from '../../../src/db/repositories/integration-credentials'
import * as integrations from '../../../src/db/repositories/integrations'
import * as syncRepository from '../../../src/db/repositories/sync'
import { linkProviderMovementInstrument } from '../../../src/lib/server/integrations/movement-link'
import {
  configureBitvavo,
  confirmBitvavo,
  disconnectBitvavo,
  getBitvavoConnectionState,
  previewBitvavo,
  syncBitvavo,
  SYNC_OVERLAP_MS,
} from '../../../src/lib/server/bitvavo/import'
import {
  listPendingReconciliationReviews,
  resolveReconciliationReview,
} from '../../../src/lib/server/reconciliation/service'
import { buildBootstrapPayload } from '../../../src/lib/server/bootstrap-payload'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { applyRemoteChanges, parseSyncBootstrap } from '../../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../../src/lib/client/state-projection'
import { runWithDb } from '../../../src/db/database'
import { runServer } from '../../../src/lib/server/runtime'
import fixture from '../../unit/fixtures/bitvavo-real-sanitized.json'

const env = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }
const [purchase, sale] = fixture.transactions
let testDb: TestDatabase
let remote: unknown[]
let requests: URL[]
let status: number
let onRequest: (() => Promise<void>) | undefined
let onStatement: ((statement: ExecutedStatement) => void) | undefined
const http: typeof fetch = async (input) => {
  requests.push(new URL(String(input)))
  await onRequest?.()
  if (status !== 200) return new Response('provider body with test-secret', { status })
  return Response.json({ items: remote, currentPage: 1, totalPages: 1 })
}

beforeEach(() => {
  onRequest = undefined
  onStatement = undefined
  testDb = createTestDb({ onStatement: (statement) => onStatement?.(statement) })
  remote = [purchase, sale]
  requests = []
  status = 200
})
afterEach(() => testDb.close())

const run = <A, E>(effect: Parameters<typeof runServer<A, E>>[1]) =>
  runServer(testDb.db, effect, http)
const db = <A, E>(effect: Parameters<typeof runWithDb<A, E>>[1]) => runWithDb(testDb.db, effect)

async function createUser(email = 'owner@example.com') {
  const user = await db(users.create({ email }))
  const account = await db(
    accounts.create(user.id, { name: 'Bitvavo', kind: 'cash', currency: 'EUR', openingBalance: 0 }),
  )
  const investment = await db(
    accounts.create(user.id, {
      name: 'Crypto',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  return { user, account, investment }
}

async function configure(
  userId: string,
  accountId: string,
  patch: Partial<{ apiKey: string; apiSecret: string; startDate: string; timeZone: string }> = {},
) {
  await run(
    configureBitvavo(userId, env, {
      apiKey: 'key',
      apiSecret: 'secret',
      accountId,
      startDate: '2019-01-01',
      timeZone: 'Europe/Madrid',
      ...patch,
    }),
  )
}

/** A user whose first import already completed. */
async function importedUser(email?: string) {
  const { user, account, investment } = await createUser(email)
  await configure(user.id, account.id)
  const preview = await run(previewBitvavo(user.id, env))
  await run(confirmBitvavo(user.id, preview.id, []))
  return { user, account, investment }
}

const movements = async (userId: string) => (await db(buildBootstrapPayload(userId))).transactions
const providerOperations = async (userId: string) =>
  (await db(buildBootstrapPayload(userId))).providerOperations
const movementByExternal = async (userId: string, externalId: string) => {
  const payload = await db(buildBootstrapPayload(userId))
  const link = payload.movementLinks.find(
    (candidate) =>
      payload.providerOperations.find((op) => op.id === candidate.providerOperationId)
        ?.externalId === externalId,
  )
  return payload.transactions.find((row) => row.id === link?.transactionId)
}
const connections = async (userId: string) =>
  (await db(integrations.listConnectionsByUser(userId))).filter((row) => row.provider === 'bitvavo')
const connection = async (userId: string) => {
  const rows = await connections(userId)
  return rows.find((row) => row.settings != null) ?? rows[0]
}

describe('incremental sync', () => {
  it('re-reads an overlap before the cursor and classifies by external identity', async () => {
    const { user } = await importedUser()
    const later = {
      ...purchase,
      transactionId: 'example-3',
      executedAt: '2020-01-03T09:00:00.000Z',
    }
    remote = [purchase, sale, later]
    const result = await run(syncBitvavo(user.id, env))
    expect(result).toEqual({
      status: 'success',
      counts: { created: 1, updated: 0, unchanged: 2, skipped: 0 },
    })
    expect(Number(requests.at(-1)?.searchParams.get('fromDate'))).toBe(
      Date.parse(sale.executedAt) - SYNC_OVERLAP_MS,
    )
    expect(await movements(user.id)).toHaveLength(3)
    expect((await connection(user.id))?.cursor).toBe(later.executedAt)

    const again = await run(syncBitvavo(user.id, env))
    expect(again.counts).toEqual({ created: 0, updated: 0, unchanged: 3, skipped: 0 })
    expect(await movements(user.id)).toHaveLength(3)
  })

  it('imports and corrects a sub-cent unit price with its full decimal precision', async () => {
    const { user, account } = await createUser()
    const shib = {
      transactionId: 'example-shib',
      executedAt: '2020-01-02T00:00:00.000Z',
      type: 'buy',
      priceCurrency: 'EUR',
      priceAmount: '0.00001234',
      sentCurrency: 'EUR',
      sentAmount: '24.68',
      receivedCurrency: 'SHIB',
      receivedAmount: '2000000',
      feesCurrency: 'EUR',
      feesAmount: '0',
    }
    remote = [shib]
    await configure(user.id, account.id)
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))

    expect((await movements(user.id))[0].tradeDetail).toMatchObject({
      units: 2_000_000,
      unitPrice: 0.00001234,
    })
    expect(testDb.sqlite.prepare('SELECT unit_price FROM investment_trade_details').all()).toEqual([
      { unit_price: '0.00001234' },
    ])

    remote = [
      {
        ...shib,
        priceAmount: '0.00009876',
        sentAmount: '197.52',
      },
    ]
    const result = await run(syncBitvavo(user.id, env))
    expect(result.counts).toMatchObject({ updated: 1, unchanged: 0 })
    expect((await movements(user.id))[0]).toMatchObject({
      tradeDetail: { unitPrice: 0.00009876 },
    })
    expect(await providerOperations(user.id)).toMatchObject([
      { externalId: 'example-shib', unitPrice: '0.00009876' },
    ])
    expect(testDb.sqlite.prepare('SELECT unit_price FROM investment_trade_details').all()).toEqual([
      { unit_price: '0.00009876' },
    ])
  })

  it('publishes the final row version when a local edit races a Bitvavo correction', async () => {
    const { user } = await importedUser()
    const before = await db(buildBootstrapPayload(user.id))
    const movement = (await movementByExternal(user.id, purchase.transactionId))!
    expect(before.transactions).toHaveLength(2)
    remote = [{ ...purchase, feesAmount: '0.02789334395' }, sale]

    // A local command arrives at the correction's read. Its continuation is
    // created here, outside the correction's transaction context, so it runs
    // like a concurrent `/api/sync` request on the shared connection.
    let armed = true
    let fireLocal!: () => void
    onStatement = ({ sql, params }) => {
      if (
        armed &&
        /^\s*select\b/i.test(sql) &&
        /from\s+"?transactions"?/i.test(sql) &&
        params.includes(movement.id)
      ) {
        armed = false
        fireLocal()
      }
    }
    const localTrigger = new Promise<void>((resolve) => {
      fireLocal = resolve
    })
    const localEdit = localTrigger.then(() =>
      db(
        applySyncBatch(user.id, [
          {
            commandId: 'local-race-edit',
            action: 'update',
            entityType: 'transaction',
            entityId: movement.id,
            baseVersion: movement.version ?? 1,
            patch: { declared: true, description: 'Edición local' },
          },
        ]),
      ),
    )

    await run(syncBitvavo(user.id, env))
    await localEdit

    const changes = await db(syncRepository.listChangesSince(user.id, before.revision))
    const latest = changes.filter((change) => change.entityType === 'transaction').at(-1)!
    expect(latest).toMatchObject({
      entityType: 'transaction',
      entityId: movement.id,
      changeType: 'update',
    })
    const after = await db(buildBootstrapPayload(user.id))
    const row = after.transactions.find((item) => item.id === movement.id)!
    expect(
      after.providerOperations.find((op) => op.externalId === purchase.transactionId),
    ).toMatchObject({
      fee: '0.02789334395',
      amount: '6.86',
    })
    expect(JSON.parse(latest.payload!)).toMatchObject({ version: row.version })

    // The client applies the change stream and ends up with the server's row,
    // including its real final version.
    const client = projectSyncState(
      applyRemoteChanges(parseSyncBootstrap(before), changes, after.revision),
    )
    const server = projectSyncState(parseSyncBootstrap(after))
    const clientRow = client.transactions.find((item) => item.id === movement.id)
    const serverRow = server.transactions.find((item) => item.id === movement.id)
    expect(clientRow).toMatchObject({
      version: row.version,
      declared: serverRow!.declared,
      description: serverRow!.description,
      amount: serverRow!.amount,
      provenance: serverRow!.provenance,
    })
  })

  it('applies a remote correction and keeps declaration and the instrument link', async () => {
    const { user } = await importedUser()
    // La importación ya creó el catálogo BTC|cripto (#622): se reutiliza.
    const instrument = (await db(market.getInstrumentByIdentity('BTC', 'cripto')))!
    await db(market.createUserInstrument(user.id, { instrumentId: instrument.id }))
    const [bought] = await movements(user.id)
    await db(linkProviderMovementInstrument(user.id, bought.id, instrument.id))
    const linked = (await movements(user.id))[0]
    await db(
      applySyncBatch(user.id, [
        {
          commandId: 'declare',
          action: 'update',
          entityType: 'transaction',
          entityId: linked.id,
          baseVersion: linked.version,
          patch: { declared: true, description: 'Mis notas' },
        },
      ]),
    )
    remote = [{ ...purchase, feesAmount: '0.02789334395' }, sale]
    const result = await run(syncBitvavo(user.id, env))
    expect(result.counts).toMatchObject({ updated: 1, unchanged: 1 })
    expect((await movements(user.id))[0]).toMatchObject({
      declared: true,
      description: 'Mis notas',
      amount: 6.86,
      tradeDetail: { instrumentId: instrument.id },
    })
    expect(
      (await providerOperations(user.id)).find((op) => op.externalId === purchase.transactionId),
    ).toMatchObject({ fee: '0.02789334395', amount: '6.86' })
  })

  it('keeps the connection of another user untouched', async () => {
    const owner = await importedUser()
    const stranger = await createUser('stranger@example.com')
    await expect(run(syncBitvavo(stranger.user.id, env))).rejects.toThrow('Conecta Bitvavo')
    await expect(run(disconnectBitvavo(stranger.user.id))).resolves.toBeUndefined()
    expect(await connection(owner.user.id)).toBeDefined()
    expect(await movements(stranger.user.id)).toEqual([])
    expect(
      await db(integrations.listIntegrationAudit(stranger.user.id, 'bitvavo')),
    ).not.toContainEqual(expect.objectContaining({ action: 'sync' }))
  })
})

describe('skipped operations', () => {
  it('recovers on retry the operations skipped before an investment account existed', async () => {
    const user = await db(users.create({ email: 'owner@example.com' }))
    const account = await db(
      accounts.create(user.id, {
        name: 'Bitvavo',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    await configure(user.id, account.id)
    const preview = await run(previewBitvavo(user.id, env))
    expect(preview.operations.map((operation) => operation.suggestion)).toEqual([
      'incompatible',
      'incompatible',
    ])
    await run(confirmBitvavo(user.id, preview.id, []))
    expect(await movements(user.id)).toEqual([])

    await db(
      accounts.create(user.id, {
        name: 'Crypto',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    expect(await run(syncBitvavo(user.id, env, { retrySkipped: true }))).toEqual({
      status: 'success',
      counts: { created: 2, updated: 0, unchanged: 0, skipped: 0 },
    })
    expect(await run(syncBitvavo(user.id, env, { retrySkipped: true }))).toMatchObject({
      counts: { created: 0, unchanged: 2 },
    })
    expect(await movements(user.id)).toHaveLength(2)
  })
})

describe('imported operations Bitvavo no longer accepts', () => {
  const withdrawn = { ...purchase, priceCurrency: 'USD' }

  async function userWithReview() {
    const { user, account } = await importedUser()
    remote = [withdrawn, sale]
    await run(syncBitvavo(user.id, env))
    const [review] = await db(listPendingReconciliationReviews(user.id))
    return { user, account, review }
  }

  it('does not count as skipped an operation whose Movement the person kept', async () => {
    const { user, review } = await userWithReview()
    await db(
      resolveReconciliationReview(user.id, review.operation.id, {
        kind: 'linkMovement',
        transactionId: review.linkedMovement!.transactionId,
      }),
    )

    expect(await run(syncBitvavo(user.id, env, { retrySkipped: true }))).toEqual({
      status: 'success',
      counts: { created: 0, updated: 0, unchanged: 2, skipped: 0 },
    })
    expect((await db(getBitvavoConnectionState(user.id))).skipped).toEqual([])
    expect(await db(listPendingReconciliationReviews(user.id))).toEqual([])
    expect(await movements(user.id)).toHaveLength(2)
  })

  it('recognizes after reconnecting an operation that was in review, without duplicating it', async () => {
    const { user, account } = await userWithReview()
    await db(disconnectBitvavo(user.id))
    remote = [purchase, sale]
    await configure(user.id, account.id)
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))

    expect(await movements(user.id)).toHaveLength(2)
    expect(await db(listPendingReconciliationReviews(user.id))).toEqual([])
  })
})

describe('credentials and attention', () => {
  it('leaves the connection in «Requiere atención» when Bitvavo rejects the key', async () => {
    const { user } = await importedUser()
    status = 401
    await expect(run(syncBitvavo(user.id, env))).rejects.toThrow('lectura')
    const state = await connection(user.id)
    expect(state).toMatchObject({ needsAttention: true, lastAttemptStatus: 'attention' })
    expect(state?.lastError).not.toContain('test-secret')
  })

  it('also asks for attention when the key is rejected while preparing a preview', async () => {
    const { user, account } = await createUser()
    await configure(user.id, account.id)
    status = 403
    await expect(run(previewBitvavo(user.id, env))).rejects.toThrow('lectura')
    expect(await connection(user.id)).toMatchObject({ needsAttention: true })
  })

  it('replaces the credential without losing cursor or movements', async () => {
    const { user, account } = await importedUser()
    status = 401
    await expect(run(syncBitvavo(user.id, env))).rejects.toThrow()
    const cursor = (await connection(user.id))?.cursor
    status = 200
    await configure(user.id, account.id, { apiKey: 'new-key', apiSecret: 'new-secret' })
    expect(await connection(user.id)).toMatchObject({ needsAttention: false, cursor })
    expect(
      JSON.parse((await db(credentials.getByProvider(user.id, 'bitvavo', env)))!.secret),
    ).toEqual({ apiKey: 'new-key', apiSecret: 'new-secret' })
    expect(await movements(user.id)).toHaveLength(2)
    await expect(run(syncBitvavo(user.id, env))).resolves.toMatchObject({ status: 'success' })
  })
})

describe('settings after the first import', () => {
  /** What another tab leaves in the row by saving an earlier start date, at an exact statement. */
  function saveEarlierStartDate() {
    testDb.sqlite
      .prepare(
        'UPDATE integration_connections SET settings = ?, cursor = NULL, version = version + 1',
      )
      .run(JSON.stringify({ startDate: '2019-01-01', timeZone: 'Europe/Madrid' }))
  }

  it('imports more history when the start date moves earlier and deletes nothing when it moves later', async () => {
    const { user, account } = await createUser()
    const older = {
      ...purchase,
      transactionId: 'example-0',
      executedAt: '2019-06-01T10:00:00.000Z',
    }
    remote = [older, purchase, sale]
    await configure(user.id, account.id, { startDate: '2020-01-01' })
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))
    expect(await movements(user.id)).toHaveLength(2)

    await configure(user.id, account.id, { startDate: '2019-01-01' })
    expect((await connection(user.id))?.cursor).toBeNull()
    await run(syncBitvavo(user.id, env))
    expect(await movements(user.id)).toHaveLength(3)

    await configure(user.id, account.id, { startDate: '2020-01-02' })
    expect(await movements(user.id)).toHaveLength(3)
  })

  it('re-reads older history when the start date moves earlier during a running sync', async () => {
    const { user, account } = await createUser()
    const older = {
      ...purchase,
      transactionId: 'example-0',
      executedAt: '2019-06-01T10:00:00.000Z',
    }
    remote = [older, purchase, sale]
    await configure(user.id, account.id, { startDate: '2020-01-01' })
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))

    onRequest = async () => {
      onRequest = undefined
      await configure(user.id, account.id, {
        apiKey: undefined,
        apiSecret: undefined,
        startDate: '2019-01-01',
      })
    }
    await run(syncBitvavo(user.id, env))
    await run(syncBitvavo(user.id, env))

    expect(await movements(user.id)).toHaveLength(3)
  })

  it('syncs from the start date saved just before the sync takes its lease', async () => {
    const { user, account } = await createUser()
    remote = [purchase, sale]
    await configure(user.id, account.id, { startDate: '2020-01-01' })
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))

    onStatement = ({ sql }) => {
      if (!/^update "integration_connections" set "lock_token"/i.test(sql)) return
      onStatement = undefined
      saveEarlierStartDate()
    }
    await run(syncBitvavo(user.id, env))

    expect(Number(requests.at(-1)?.searchParams.get('fromDate'))).toBe(Date.UTC(2018, 11, 31))
  })

  it('rematerializes date and time from the original UTC instant when the zone changes', async () => {
    const { user, account } = await importedUser()
    // 2020-01-01T00:00Z: 01:00 on 1 January in Madrid, 19:00 on 31 December in New York.
    await configure(user.id, account.id, { timeZone: 'America/New_York' })
    const [bought] = await movements(user.id)
    expect(bought).toMatchObject({
      date: '2019-12-31',
      time: '19:00:00',
    })
    expect(
      (await providerOperations(user.id)).find((op) => op.externalId === purchase.transactionId),
    ).toMatchObject({
      executedAt: purchase.executedAt,
      timeZone: 'America/New_York',
    })
    await configure(user.id, account.id, { timeZone: 'Europe/Madrid' })
    expect((await movements(user.id))[0]).toMatchObject({ date: '2020-01-01', time: '01:00:00' })
    expect(
      (await providerOperations(user.id)).find((op) => op.externalId === purchase.transactionId),
    ).toMatchObject({ timeZone: 'Europe/Madrid' })
    // A sync afterwards finds nothing to correct.
    expect((await run(syncBitvavo(user.id, env))).counts).toMatchObject({ updated: 0 })
  })

  it('leaves in review, without importing it, an operation whose local day changes with the zone', async () => {
    const { user, account, investment } = await importedUser()
    const [instrument] = await db(market.listInstruments())
    // 23:30Z on the 2nd: the 3rd in Madrid, the day it was written down by hand.
    await db(
      transactions.create(user.id, {
        accountId: account.id,
        destinationAccountId: investment.id,
        categoryId: null,
        type: 'investment',
        date: '2020-01-03',
        description: 'A mano',
        amount: 501,
        currency: 'EUR',
        operation: {
          instrumentId: instrument.id,
          side: 'buy',
          units: 0.01,
          unitPrice: 50000,
          fee: 1,
        },
      }),
    )
    remote = [
      purchase,
      sale,
      {
        ...purchase,
        transactionId: 'example-3',
        executedAt: '2020-01-02T23:30:00.000Z',
        priceAmount: '50000',
        sentAmount: '500',
        receivedAmount: '0.01',
        feesAmount: '1',
      },
    ]
    await run(syncBitvavo(user.id, env))
    expect(await db(listPendingReconciliationReviews(user.id))).toHaveLength(1)

    await configure(user.id, account.id, { timeZone: 'UTC' })
    await run(syncBitvavo(user.id, env))

    expect(await movements(user.id)).toHaveLength(3)
    expect(await db(listPendingReconciliationReviews(user.id))).toMatchObject([
      { operation: { externalId: 'example-3', timeZone: 'UTC' } },
    ])
  })
})

describe('disconnect', () => {
  it('removes configuration and credential, keeps movements and recognizes them on reconnect', async () => {
    const { user, account } = await importedUser()
    await run(disconnectBitvavo(user.id))
    expect(await connection(user.id)).toMatchObject({
      settings: null,
      accountId: null,
      cursor: null,
      lastSuccessAt: null,
    })
    expect(await db(credentials.getByProvider(user.id, 'bitvavo', env))).toBeUndefined()
    expect(await movements(user.id)).toHaveLength(2)
    await expect(
      db(transactions.remove(user.id, (await movements(user.id))[0].id)),
    ).rejects.toThrow('vínculo externo')

    await configure(user.id, account.id)
    const preview = await run(previewBitvavo(user.id, env))
    expect(preview.operations.every((op) => op.alreadyImported)).toBe(true)
    const result = await run(confirmBitvavo(user.id, preview.id, []))
    expect(result.counts).toMatchObject({ created: 0, unchanged: 2 })
    expect(await movements(user.id)).toHaveLength(2)
  })
})

describe('audit', () => {
  it('records configuration, credential reads, syncs and disconnection without secrets', async () => {
    const { user } = await importedUser()
    await run(syncBitvavo(user.id, env))
    status = 401
    await expect(run(syncBitvavo(user.id, env))).rejects.toThrow()
    await run(disconnectBitvavo(user.id))
    const events = await db(integrations.listIntegrationAudit(user.id, 'bitvavo'))
    expect(events.map((event) => `${event.action}:${event.outcome}`)).toEqual(
      expect.arrayContaining([
        'configure:success',
        'credential_read:success',
        'sync:success',
        'sync:attention',
        'disconnect:success',
      ]),
    )
    const serialized = JSON.stringify(events)
    for (const secret of ['secret', 'key"', 'priceAmount', 'example-1', '76953'])
      expect(serialized).not.toContain(secret)
  })
})

describe('automatic sync announced to the panel', () => {
  const announced = async (userId: string) =>
    (await run(getBitvavoConnectionState(userId))).connection?.syncsAutomatically

  it('is announced after the first import and not without a stored key', async () => {
    const { user, account } = await createUser()
    await configure(user.id, account.id)
    expect(await announced(user.id)).toBe(false)
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))
    expect(await announced(user.id)).toBe(true)

    // As a connection restored from an export.
    await db(credentials.removeByUser(user.id))
    expect(await announced(user.id)).toBe(false)
  })

  it('is not announced while the linked account is archived', async () => {
    const { user, account } = await importedUser()
    await db(accounts.update(user.id, account.id, { isArchived: true }))
    expect(await announced(user.id)).toBe(false)
  })
})

describe('instrument of an imported operation', () => {
  const newCoin = {
    ...purchase,
    transactionId: 'example-new-coin',
    executedAt: '2020-01-02T10:00:00.000Z',
    receivedCurrency: 'SOL',
  }
  const published = async (userId: string) =>
    (await db(syncRepository.listChangesSince(userId, 0))).filter(
      (change) => change.entityType === 'userInstrument',
    )
  const followed = (userId: string) => db(market.listUserInstrumentsByUser(userId))

  it('publishes the instrument it starts to follow, once and before its movement', async () => {
    const { user } = await importedUser()
    const before = (await published(user.id)).length
    remote = [purchase, sale, newCoin]
    await run(syncBitvavo(user.id, env))
    await run(syncBitvavo(user.id, env))

    const [change, ...others] = (await published(user.id)).slice(before)
    expect(others).toEqual([])
    const movement = await movementByExternal(user.id, 'example-new-coin')
    expect(change).toMatchObject({ changeType: 'create' })
    expect(JSON.parse(change.payload!)).toMatchObject({
      id: change.entityId,
      instrumentId: movement!.tradeDetail!.instrumentId,
    })
    const created = (await db(syncRepository.listChangesSince(user.id, 0))).find(
      (candidate) => candidate.entityId === movement!.id,
    )
    expect(change.revision).toBeLessThan(created!.revision)
  })

  it('does not follow an instrument that it could not publish', async () => {
    const { user } = await importedUser()
    const before = await followed(user.id)
    remote = [purchase, sale, newCoin]
    testDb.sqlite.exec(
      `CREATE TRIGGER fail_publish BEFORE INSERT ON sync_changes
       WHEN NEW.entity_type = 'userInstrument' BEGIN SELECT RAISE(ABORT, 'simulated'); END`,
    )
    await expect(run(syncBitvavo(user.id, env))).rejects.toThrow()
    expect(await followed(user.id)).toEqual(before)
  })

  it('does not follow again the instrument the person removed while its operations are unchanged', async () => {
    const { user } = await importedUser()
    for (const { id } of await followed(user.id)) await db(market.removeUserInstrument(user.id, id))

    const { counts } = await run(syncBitvavo(user.id, env))

    expect(counts).toMatchObject({ unchanged: 2 })
    expect(await followed(user.id)).toEqual([])
  })

  it('follows and publishes it again only when an operation waiting for a local account becomes a movement', async () => {
    const { user, investment } = await createUser()
    await db(accounts.update(user.id, investment.id, { isArchived: true }))
    const account = (await db(accounts.listByUser(user.id))).find((row) => row.kind === 'cash')!
    await configure(user.id, account.id)
    const preview = await run(previewBitvavo(user.id, env))
    await run(confirmBitvavo(user.id, preview.id, []))
    expect(await movements(user.id)).toHaveLength(0)
    for (const { id } of await followed(user.id)) await db(market.removeUserInstrument(user.id, id))

    await run(syncBitvavo(user.id, env))
    expect(await followed(user.id)).toEqual([])
    const before = (await published(user.id)).length

    await db(accounts.update(user.id, investment.id, { isArchived: false }))
    await run(syncBitvavo(user.id, env))
    expect(await movements(user.id)).toHaveLength(2)
    expect(await followed(user.id)).toHaveLength(1)
    expect(await published(user.id)).toHaveLength(before + 1)
  })

  it('resolves the instrument again when the provider corrects the coin', async () => {
    const { user } = await importedUser()
    remote = [{ ...purchase, receivedCurrency: 'SOL' }, sale]
    await run(syncBitvavo(user.id, env))

    const corrected = (await providerOperations(user.id)).find(
      (operation) => operation.externalId === purchase.transactionId,
    )!
    const instrument = await db(market.getInstrument(corrected.instrumentId!))
    expect(instrument).toMatchObject({ symbol: 'SOL' })
  })
})
