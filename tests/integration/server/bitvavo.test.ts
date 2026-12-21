import { afterEach, beforeEach, expect, it } from 'vitest'
import { createTestDb, type TestDatabase } from './setup'
import * as users from '../../../src/db/repositories/users'
import * as accounts from '../../../src/db/repositories/accounts'
import * as transactions from '../../../src/db/repositories/transactions'
import {
  configureBitvavo,
  previewBitvavo,
  confirmBitvavo,
} from '../../../src/lib/server/bitvavo/import'
import { buildBootstrapPayload } from '../../../src/lib/server/bootstrap-payload'
import fixture from '../../unit/fixtures/bitvavo-real-sanitized.json'
import * as integrations from '../../../src/db/repositories/integrations'
import * as sync from '../../../src/db/repositories/sync'
import * as market from '../../../src/db/repositories/market'
import * as recurringRules from '../../../src/db/repositories/recurring-rules'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { parseSyncBootstrap } from '../../../src/lib/client/sync-read-model'
import { projectSyncState } from '../../../src/lib/client/state-projection'
import { runWithDb } from '../../../src/db/database'
import { runServer } from '../../../src/lib/server/runtime'

let testDb: TestDatabase
const env = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }
const http: typeof fetch = async () =>
  Response.json({ items: fixture.transactions, currentPage: 1, totalPages: 1 })
beforeEach(() => {
  testDb = createTestDb()
})
afterEach(() => testDb.close())

async function importedUser() {
  const { user, account } = await configuredUser()
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), http)
  await runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))
  return {
    user,
    account,
    preview,
    bootstrap: await runWithDb(testDb.db, buildBootstrapPayload(user.id)),
  }
}

it('imports a closed preview idempotently', async () => {
  const { user, preview } = await importedUser()
  await runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))
  expect((await runWithDb(testDb.db, buildBootstrapPayload(user.id))).transactions).toHaveLength(2)
})

it('retains exact external records and generic provenance through bootstrap and projection', async () => {
  const { bootstrap } = await importedUser()
  expect(bootstrap.providerOperations).toMatchObject([
    {
      provider: 'bitvavo',
      externalId: 'example-1',
      side: 'buy',
      quantity: '0.00008878285',
      unitPrice: '76953',
      fee: '0.01789334395',
      amount: '6.85',
      compatibility: 'compatible',
    },
    {
      provider: 'bitvavo',
      externalId: 'example-2',
      side: 'sell',
      fee: '0.14748650471',
      amount: '58.33186',
    },
  ])
  expect(bootstrap.movementLinks).toMatchObject([
    { provider: 'bitvavo', role: 'origin', transactionId: bootstrap.transactions[0].id },
    { provider: 'bitvavo', role: 'origin', transactionId: bootstrap.transactions[1].id },
  ])
  expect(bootstrap.transactions[0]).toMatchObject({ declared: false })
  expect(bootstrap.transactions[1].amount).toBe(-58.33)
  const state = projectSyncState(parseSyncBootstrap(bootstrap))
  expect(state.transactions[0].provenance).toMatchObject({
    provider: 'bitvavo',
    externalId: 'example-1',
    compatibility: 'compatible',
    role: 'origin',
  })
  expect(state.transactions[0].provenance).not.toHaveProperty('remoteOperation')
})

it('does not expose credentials in the synchronized bootstrap', async () => {
  const { bootstrap } = await importedUser()
  expect(JSON.stringify(bootstrap)).not.toContain('secret')
})

it('isolates an import preview from another user', async () => {
  const { preview } = await importedUser()
  const stranger = await runWithDb(testDb.db, users.create({ email: 'stranger@example.com' }))
  await expect(runServer(testDb.db, confirmBitvavo(stranger.id, preview.id, []))).rejects.toThrow()
  expect((await runWithDb(testDb.db, buildBootstrapPayload(stranger.id))).transactions).toEqual([])
})

it('rejects deletion of a provider-governed movement through its link', async () => {
  const { user, bootstrap } = await importedUser()
  await expect(
    runWithDb(testDb.db, transactions.remove(user.id, bootstrap.transactions[0].id)),
  ).rejects.toThrow('vínculo externo')
})

async function configuredUser() {
  const user = await runWithDb(testDb.db, users.create({ email: 'owner@example.com' }))
  const account = await runWithDb(
    testDb.db,
    accounts.create(user.id, {
      name: 'Bitvavo',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const destination = await runWithDb(
    testDb.db,
    accounts.create(user.id, {
      name: 'Crypto',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  await runServer(
    testDb.db,
    configureBitvavo(user.id, env, {
      apiKey: 'key',
      apiSecret: 'secret',
      accountId: account.id,
      startDate: '2019-01-01',
      timeZone: 'Europe/Madrid',
    }),
    http,
  )
  return { user, account, destination }
}

/** A BTC instrument and the investment account a manual purchase lands in (#622). */
async function seedBtc(userId: string, destinationId: string) {
  const instrument = await runWithDb(
    testDb.db,
    market.createInstrument({ symbol: 'BTC', market: 'cripto', type: 'crypto', currency: 'EUR' }),
  )
  return { destinationId, instrumentId: instrument.id }
}

it('requires explicit duplicate resolution and links the chosen manual movement', async () => {
  const { user, account, destination } = await configuredUser()
  const btc = await seedBtc(user.id, destination.id)
  const manual = await runWithDb(
    testDb.db,
    transactions.create(user.id, {
      accountId: account.id,
      destinationAccountId: btc.destinationId,
      type: 'investment',
      date: '2020-01-01',
      amount: 6.85,
      currency: 'EUR',
      declared: true,
      operation: {
        instrumentId: btc.instrumentId,
        side: 'buy',
        units: 0.00008878285,
        unitPrice: 76953,
        fee: 0.02,
      },
    }),
  )
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), http)
  expect(preview.operations[0].candidates.map((candidate) => candidate.id)).toEqual([manual.id])
  await expect(runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))).rejects.toThrow(
    'duplicados',
  )
  expect(await runWithDb(testDb.db, transactions.listByUser(user.id))).toHaveLength(1)
  await runServer(
    testDb.db,
    confirmBitvavo(user.id, preview.id, [{ externalId: 'example-1', transactionId: manual.id }]),
  )
  const bootstrap = await runWithDb(testDb.db, buildBootstrapPayload(user.id))
  expect(bootstrap.transactions).toHaveLength(2)
  expect(bootstrap.transactions.find((row) => row.id === manual.id)).toMatchObject({
    declared: true,
  })
  const state = projectSyncState(parseSyncBootstrap(bootstrap))
  expect(state.transactions.find((row) => row.id === manual.id)?.provenance).toMatchObject({
    provider: 'bitvavo',
    externalId: 'example-1',
    role: 'origin',
  })
  expect(bootstrap.providerOperations.find((op) => op.externalId === 'example-1')).toMatchObject({
    compatibility: 'compatible',
    fee: '0.01789334395',
  })
})

it('resumes a partial failure without advancing the cursor or duplicating completed movements', async () => {
  const { user } = await configuredUser()
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), http)
  testDb.sqlite.exec(
    "CREATE TRIGGER fail_sale BEFORE INSERT ON investment_trade_details WHEN NEW.side = 'sell' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
  )
  await expect(runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))).rejects.toThrow(
    'reintentar',
  )
  const connection = async () =>
    (await runWithDb(testDb.db, integrations.listConnectionsByUser(user.id))).find(
      (row) => row.provider === 'bitvavo',
    )
  expect((await connection())?.cursor).toBeNull()
  expect((await runWithDb(testDb.db, buildBootstrapPayload(user.id))).transactions).toHaveLength(1)
  testDb.sqlite.exec('DROP TRIGGER fail_sale')
  await runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))
  expect((await runWithDb(testDb.db, buildBootstrapPayload(user.id))).transactions).toHaveLength(2)
  expect((await connection())?.cursor).toBe('2020-01-01T00:01:00.000Z')
  const changes = await runWithDb(testDb.db, sync.listChangesSince(user.id, 0))
  const transactionChanges = changes.filter((change) => change.entityType === 'transaction')
  expect(transactionChanges).toHaveLength(2)
  const after = await runWithDb(testDb.db, buildBootstrapPayload(user.id))
  expect(after.providerOperations.find((op) => op.externalId === 'example-2')?.fee).toBe(
    '0.14748650471',
  )
  expect(JSON.parse(transactionChanges[1].payload!).tradeDetail.fee).toBe(0.15)
})

it('automatically links a unique symbol belonging to the user', async () => {
  const { user } = await configuredUser()
  const instrument = await runWithDb(
    testDb.db,
    market.createInstrument({
      symbol: 'BTC',
      market: 'cripto',
      type: 'crypto',
      provider: 'coingecko',
      currency: 'EUR',
    }),
  )
  await runWithDb(testDb.db, market.createUserInstrument(user.id, { instrumentId: instrument.id }))
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), http)
  await runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))
  expect(
    (await runWithDb(testDb.db, buildBootstrapPayload(user.id))).transactions[0].tradeDetail
      ?.instrumentId,
  ).toBe(instrument.id)
})

it('synchronizes declaration changes without losing the remote operation', async () => {
  const { user, bootstrap } = await importedUser()
  const purchase = bootstrap.transactions[0]
  const updated = await runWithDb(
    testDb.db,
    applySyncBatch(user.id, [
      {
        commandId: 'declare',
        action: 'update',
        entityType: 'transaction',
        entityId: purchase.id,
        baseVersion: purchase.version,
        patch: { declared: true },
      },
    ]),
  )
  expect(updated.results[0]).toMatchObject({
    status: 'applied',
    entity: { declared: true, tradeDetail: { units: 0.00008878285 } },
  })
})

it('rejects synchronized changes to remote financial fields', async () => {
  const { user, bootstrap } = await importedUser()
  const purchase = bootstrap.transactions[0]
  const rejected = await runWithDb(
    testDb.db,
    applySyncBatch(user.id, [
      {
        commandId: 'change-financial',
        action: 'update',
        entityType: 'transaction',
        entityId: purchase.id,
        baseVersion: purchase.version,
        patch: { amount: 100 },
      },
    ]),
  )
  expect(rejected.results[0].status).toBe('rejected')
})

it('offers historical sales calculated with gross plus fee as explicit duplicate candidates', async () => {
  const { user, account, destination } = await configuredUser()
  const btc = await seedBtc(user.id, destination.id)
  const manual = await runWithDb(
    testDb.db,
    transactions.create(user.id, {
      accountId: account.id,
      destinationAccountId: btc.destinationId,
      type: 'investment',
      date: '2020-01-01',
      amount: -58.63,
      currency: 'EUR',
      operation: {
        instrumentId: btc.instrumentId,
        side: 'sell',
        units: 0.0005,
        unitPrice: 116958.69300942,
        fee: 0.15,
      },
    }),
  )
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), http)
  expect(preview.operations.find((op) => op.side === 'sell')?.candidates.map((c) => c.id)).toEqual([
    manual.id,
  ])
})

it('preserves a local description when linking an explicit manual duplicate', async () => {
  const { user, account, destination } = await configuredUser()
  const btc = await seedBtc(user.id, destination.id)
  const manual = await runWithDb(
    testDb.db,
    transactions.create(user.id, {
      accountId: account.id,
      destinationAccountId: btc.destinationId,
      type: 'investment',
      date: '2020-01-01',
      amount: 6.85,
      currency: 'EUR',
      description: 'My purchase notes',
      operation: {
        instrumentId: btc.instrumentId,
        side: 'buy',
        units: 0.00008878285,
        unitPrice: 76953,
        fee: 0.02,
      },
    }),
  )
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), http)
  await runServer(
    testDb.db,
    confirmBitvavo(user.id, preview.id, [{ externalId: 'example-1', transactionId: manual.id }]),
  )
  expect((await runWithDb(testDb.db, transactions.get(user.id, manual.id)))?.description).toBe(
    'My purchase notes',
  )
})

it('offers a unique recurring occurrence as an automatic preview proposal and fulfils it on confirm', async () => {
  const { user, account, destination } = await configuredUser()
  const instrument = await runWithDb(
    testDb.db,
    market.createInstrument({ symbol: 'BTC', market: 'cripto', type: 'crypto', currency: 'EUR' }),
  )
  const category = await runWithDb(
    testDb.db,
    accounts.createCategory(user.id, { name: 'Cripto', kind: 'investment' }),
  )
  await runWithDb(
    testDb.db,
    recurringRules.create(user.id, {
      name: 'Compra BTC recurrente',
      type: 'investment',
      accountId: account.id,
      destinationAccountId: destination.id,
      categoryId: category.id,
      amount: 6.85,
      currency: 'EUR',
      frequency: 'yearly',
      startDate: '2020-01-01',
      endDate: '2020-01-01',
      nextRunDate: '2020-01-01',
      instrumentId: instrument.id,
      side: 'buy',
      units: 0.00008878285,
      unitPrice: 76953,
      fee: 0.01789334395,
      time: '01:00',
    }),
  )
  const onePurchase: typeof fetch = async () =>
    Response.json({ items: [fixture.transactions[0]], currentPage: 1, totalPages: 1 })
  const preview = await runServer(testDb.db, previewBitvavo(user.id, env), onePurchase)
  const operation = preview.operations[0]
  expect(operation).toMatchObject({
    externalId: 'example-1',
    compatibility: 'compatible',
    alreadyImported: false,
    suggestion: 'link_occurrence',
    requiresResolution: false,
    candidates: [],
  })
  expect(operation.proposals).toEqual([
    expect.objectContaining({
      kind: 'recurringOccurrence',
      dueDate: '2020-01-01',
      side: 'buy',
      instrumentId: instrument.id,
    }),
  ])

  await runServer(testDb.db, confirmBitvavo(user.id, preview.id, []))
  const bootstrap = await runWithDb(testDb.db, buildBootstrapPayload(user.id))
  expect(bootstrap.transactions).toHaveLength(1)
  expect(bootstrap.pendingMovements).toMatchObject([
    {
      status: 'confirmed',
      transactionId: bootstrap.transactions[0].id,
      amount: 6.85,
    },
  ])
  expect(bootstrap.transactions[0]).toMatchObject({
    amount: 6.85,
    date: '2020-01-01',
    destinationAccountId: destination.id,
    tradeDetail: { instrumentId: instrument.id, side: 'buy', units: 0.00008878285 },
  })
  expect(bootstrap.movementLinks).toMatchObject([
    {
      transactionId: bootstrap.transactions[0].id,
      reason: 'Ocurrencia recurrente',
      confidence: 'high',
    },
  ])
})
