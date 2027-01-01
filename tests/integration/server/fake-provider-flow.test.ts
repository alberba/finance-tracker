import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDatabase } from './setup'
import * as users from '../../../src/db/repositories/users'
import * as accounts from '../../../src/db/repositories/accounts'
import * as transactions from '../../../src/db/repositories/transactions'
import * as market from '../../../src/db/repositories/market'
import * as integrations from '../../../src/db/repositories/integrations'
import * as credentials from '../../../src/db/repositories/integration-credentials'
import * as recurringRules from '../../../src/db/repositories/recurring-rules'
import * as pendingMovements from '../../../src/db/repositories/pending-movements'
import * as syncRepository from '../../../src/db/repositories/sync'
import { runWithDb } from '../../../src/db/database'
import { runServer } from '../../../src/lib/server/runtime'
import {
  configureIntegration,
  confirmIntegrationPreview,
  previewIntegration,
  syncIntegration,
} from '../../../src/lib/server/integrations/engine'
import { registerProviderAdapter } from '../../../src/lib/server/integrations/registry'
import type { NormalizedExternalRecord } from '../../../src/lib/server/integrations/contract'
import { applySyncBatch } from '../../../src/lib/server/sync/apply-command'
import { buildBootstrapPayload } from '../../../src/lib/server/bootstrap-payload'
import {
  createFakeProviderAdapter,
  FAKE_PROVIDER_ID,
  FAKE_PROVIDER_TOKEN,
  type FakeProviderController,
} from '../../fixtures/fake-provider-adapter'

const env = { DATA_ENCRYPTION_KEY: btoa('a'.repeat(32)) }
const settings = { startAt: Date.parse('2026-01-01T00:00:00.000Z'), timeZone: 'Europe/Madrid' }
const secret = JSON.stringify({ token: FAKE_PROVIDER_TOKEN })

let testDb: TestDatabase
let fake: FakeProviderController

beforeEach(() => {
  // Las reglas anuales de marzo de 2026 tienen un solo vencimiento hasta hoy.
  vi.setSystemTime('2026-12-31T12:00:00Z')
  testDb = createTestDb()
  fake = createFakeProviderAdapter()
  registerProviderAdapter(fake.adapter)
})
afterEach(() => {
  vi.useRealTimers()
  testDb.close()
})

const db = <A, E>(effect: Parameters<typeof runWithDb<A, E>>[1]) => runWithDb(testDb.db, effect)
const run = <A, E>(effect: Parameters<typeof runServer<A, E>>[1]) => runServer(testDb.db, effect)

function compatible(
  externalId: string,
  executedAt: string,
  patch: Partial<Extract<NormalizedExternalRecord, { compatibility: 'compatible' }>> = {},
): NormalizedExternalRecord {
  return {
    externalId,
    executedAt,
    timeZone: 'Europe/Madrid',
    side: 'buy',
    symbol: 'ACME',
    quantity: '2',
    unitPrice: '50',
    fee: '0.25',
    amount: '100.25',
    currency: 'EUR',
    compatibility: 'compatible',
    ...patch,
  }
}

async function seed() {
  const user = await db(users.create({ email: 'fake-flow@example.com' }))
  const cash = await db(
    accounts.create(user.id, {
      name: 'Cuenta falso',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const investment = await db(
    accounts.create(user.id, {
      name: 'Inversión falso',
      kind: 'investment',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const category = await db(
    accounts.createCategory(user.id, { name: 'Inversiones falso', kind: 'investment' }),
  )
  const instrument = await db(
    market.createInstrument({
      symbol: 'ACME',
      market: 'XETRA',
      type: 'etf',
      currency: 'EUR',
    }),
  )
  fake.state.resolvedInstrumentId = instrument.id
  return { user, cash, investment, category, instrument }
}

const movements = (userId: string) => db(transactions.listByUser(userId))
const links = (userId: string) => db(integrations.listMovementLinksByUser(userId))
const operations = (userId: string, connectionId: string) =>
  db(integrations.listProviderOperationsByConnection(userId, connectionId))
const occurrences = (userId: string) => db(pendingMovements.listByUser(userId))
const changes = (userId: string) => db(syncRepository.listChangesSince(userId, 0))
/** Business changes excluding the connection row update each sync publishes. */
const businessChanges = async (userId: string) =>
  (await changes(userId)).filter((change) => change.entityType !== 'integrationConnection')
const connectionOf = (userId: string, connectionId: string) =>
  db(integrations.getConnection(userId, connectionId))

function countChangeTypes(
  list: ReadonlyArray<{ entityType: string; changeType: string }>,
): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const change of list) {
    const key = `${change.entityType}:${change.changeType}`
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

describe('flujo completo con el adaptador falso (#665)', () => {
  it('conecta, importa, cumple una ocurrencia recurrente única y corrige sin duplicados', async () => {
    const { user, cash, investment, category, instrument } = await seed()
    const connection = await run(
      configureIntegration(
        user.id,
        {
          provider: FAKE_PROVIDER_ID,
          accountId: cash.id,
          settings,
          credentialSecret: secret,
        },
        env,
      ),
    )
    expect(connection).toMatchObject({
      provider: FAKE_PROVIDER_ID,
      accountId: cash.id,
      settings,
      cursor: null,
      lastAttemptStatus: null,
      needsAttention: false,
    })
    expect(fake.state.validateCalls).toBe(1)
    const storedCredential = await db(credentials.getByProvider(user.id, FAKE_PROVIDER_ID, env))
    expect(JSON.parse(storedCredential!.secret)).toEqual({ token: FAKE_PROVIDER_TOKEN })
    const ciphertext = testDb.sqlite
      .prepare('SELECT ciphertext FROM integration_credentials WHERE provider = ?')
      .get(FAKE_PROVIDER_ID) as { ciphertext: string }
    expect(ciphertext.ciphertext).not.toContain(FAKE_PROVIDER_TOKEN)
    const configureAudit = await db(integrations.listIntegrationAudit(user.id, FAKE_PROVIDER_ID))
    expect(configureAudit).toMatchObject([
      {
        provider: FAKE_PROVIDER_ID,
        action: 'configure',
        outcome: 'success',
        detail: { credentialReplaced: true, settingsChanged: false, cursorReset: false },
      },
    ])
    expect(JSON.stringify(configureAudit)).not.toContain(FAKE_PROVIDER_TOKEN)

    const initialRecord = compatible('fake-initial', '2026-02-10T10:00:00.000Z', {
      quantity: '3',
      unitPrice: '10',
      fee: '0.5',
      amount: '30.5',
    })
    fake.state.records = [initialRecord]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    expect(preview).toMatchObject({
      provider: FAKE_PROVIDER_ID,
      accountId: cash.id,
      from: settings.startAt,
    })
    expect(preview.operations).toEqual([
      expect.objectContaining({
        externalId: 'fake-initial',
        compatibility: 'compatible',
        instrumentId: instrument.id,
        suggestion: 'create',
        alreadyImported: false,
        amount: '30.5',
      }),
    ])
    const imported = await run(confirmIntegrationPreview(user.id, preview.id, []))
    expect(imported.counts).toEqual({ created: 1, updated: 0, unchanged: 0, skipped: 0 })

    let bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(1)
    expect(bootstrap.transactions[0]).toMatchObject({
      accountId: cash.id,
      destinationAccountId: investment.id,
      type: 'investment',
      date: '2026-02-10',
      time: '11:00:00',
      amount: 30.5,
      currency: 'EUR',
      declared: false,
      tradeDetail: {
        instrumentId: instrument.id,
        side: 'buy',
        units: 3,
        unitPrice: 10,
        fee: 0.5,
      },
    })
    expect(bootstrap.providerOperations).toHaveLength(1)
    expect(bootstrap.movementLinks).toHaveLength(1)
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-02-10T10:00:00.000Z',
      lastAttemptStatus: 'success',
      lastCounts: { created: 1, updated: 0, unchanged: 0, skipped: 0 },
      needsAttention: false,
    })

    await db(
      recurringRules.create(user.id, {
        name: 'Compra recurrente ACME',
        type: 'investment',
        accountId: cash.id,
        destinationAccountId: investment.id,
        categoryId: category.id,
        amount: 100.25,
        currency: 'EUR',
        frequency: 'yearly',
        startDate: '2026-03-01',
        nextRunDate: '2026-03-01',
        instrumentId: instrument.id,
        side: 'buy',
        units: 2,
        unitPrice: 50,
        fee: 0.25,
        time: '10:00',
      }),
    )
    const occurrenceRecord = compatible('fake-occurrence', '2026-03-02T10:00:00.000Z', {
      quantity: '2.5',
      unitPrice: '42.1',
      fee: '0.15',
      amount: '105.4',
    })
    fake.state.records = [initialRecord, occurrenceRecord]
    const synced = await run(syncIntegration(user.id, connection.id, env))
    expect(synced).toEqual({
      status: 'success',
      counts: { created: 1, updated: 0, unchanged: 1, skipped: 0 },
    })

    const fulfilled = await occurrences(user.id)
    expect(fulfilled).toHaveLength(1)
    expect(fulfilled[0]).toMatchObject({
      status: 'confirmed',
      version: 2,
      dueDate: '2026-03-01',
      amount: 100.25,
    })
    const occurrenceMovementId = fulfilled[0].transactionId!
    bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(2)
    expect(bootstrap.movementLinks).toHaveLength(2)
    expect(bootstrap.providerOperations).toHaveLength(2)
    const occurrenceMovement = bootstrap.transactions.find(
      (row) => row.id === occurrenceMovementId,
    )!
    expect(occurrenceMovement).toMatchObject({
      accountId: cash.id,
      destinationAccountId: investment.id,
      type: 'investment',
      date: '2026-03-02',
      time: '11:00:00',
      description: 'Compra recurrente ACME',
      amount: 105.4,
      currency: 'EUR',
      declared: false,
      tradeDetail: {
        instrumentId: instrument.id,
        side: 'buy',
        units: 2.5,
        unitPrice: 42.1,
        fee: 0.15,
      },
    })
    const occurrenceOperation = bootstrap.providerOperations.find(
      (operation) => operation.externalId === 'fake-occurrence',
    )!
    const occurrenceLink = bootstrap.movementLinks.find(
      (link) => link.providerOperationId === occurrenceOperation.id,
    )!
    expect(occurrenceLink).toMatchObject({
      transactionId: occurrenceMovementId,
      role: 'origin',
      reason: 'Ocurrencia recurrente',
      confidence: 'high',
    })
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-03-02T10:00:00.000Z',
      lastAttemptStatus: 'success',
    })

    const changesAfterFulfil = await businessChanges(user.id)
    const repeated = await run(syncIntegration(user.id, connection.id, env))
    expect(repeated).toEqual({
      status: 'success',
      counts: { created: 0, updated: 0, unchanged: 2, skipped: 0 },
    })
    expect(await movements(user.id)).toHaveLength(2)
    expect(await links(user.id)).toHaveLength(2)
    expect(await operations(user.id, connection.id)).toHaveLength(2)
    expect(await businessChanges(user.id)).toHaveLength(changesAfterFulfil.length)

    const edit = await db(
      applySyncBatch(user.id, [
        {
          commandId: 'local-edit-occurrence-movement',
          action: 'update',
          entityType: 'transaction',
          entityId: occurrenceMovementId,
          baseVersion: occurrenceMovement.version,
          patch: { declared: true, description: 'Nota local' },
        },
      ]),
    )
    expect(edit.results[0]).toMatchObject({ status: 'applied' })

    fake.state.records = [
      initialRecord,
      compatible('fake-occurrence', '2026-03-02T10:00:00.000Z', {
        quantity: '2.75',
        unitPrice: '40.2',
        fee: '0.2',
        amount: '110.75',
      }),
    ]
    const corrected = await run(syncIntegration(user.id, connection.id, env))
    expect(corrected).toEqual({
      status: 'success',
      counts: { created: 0, updated: 1, unchanged: 1, skipped: 0 },
    })
    bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(2)
    expect(bootstrap.movementLinks).toHaveLength(2)
    expect(bootstrap.providerOperations).toHaveLength(2)
    expect(await occurrences(user.id)).toEqual([
      expect.objectContaining({
        ...fulfilled[0],
        transactionId: occurrenceMovementId,
      }),
    ])
    const correctedMovement = bootstrap.transactions.find((row) => row.id === occurrenceMovementId)!
    expect(correctedMovement).toMatchObject({
      version: 3,
      description: 'Nota local',
      declared: true,
      amount: 110.75,
      date: '2026-03-02',
      time: '11:00:00',
      tradeDetail: {
        instrumentId: instrument.id,
        side: 'buy',
        units: 2.75,
        unitPrice: 40.2,
        fee: 0.2,
      },
    })
    const correctedOperation = bootstrap.providerOperations.find(
      (operation) => operation.externalId === 'fake-occurrence',
    )!
    expect(correctedOperation).toMatchObject({
      id: occurrenceOperation.id,
      version: 2,
      quantity: '2.75',
      unitPrice: '40.2',
      fee: '0.2',
      amount: '110.75',
    })
    expect(
      bootstrap.movementLinks.find((link) => link.providerOperationId === occurrenceOperation.id),
    ).toMatchObject({ id: occurrenceLink.id, transactionId: occurrenceMovementId, version: 1 })

    const changesAfterCorrection = await businessChanges(user.id)
    const repeatedCorrection = await run(syncIntegration(user.id, connection.id, env))
    expect(repeatedCorrection).toEqual({
      status: 'success',
      counts: { created: 0, updated: 0, unchanged: 2, skipped: 0 },
    })
    expect(await businessChanges(user.id)).toHaveLength(changesAfterCorrection.length)
    expect(await movements(user.id)).toHaveLength(2)
    expect(await links(user.id)).toHaveLength(2)
    expect(await operations(user.id, connection.id)).toHaveLength(2)

    const audit = await db(integrations.listIntegrationAudit(user.id, FAKE_PROVIDER_ID))
    expect(audit.map((event) => `${event.action}:${event.outcome}`)).toEqual(
      expect.arrayContaining(['configure:success', 'credential_read:success', 'sync:success']),
    )
    const serializedAudit = JSON.stringify(audit)
    for (const forbidden of [FAKE_PROVIDER_TOKEN, 'fake-initial', 'fake-occurrence', 'ACME'])
      expect(serializedAudit).not.toContain(forbidden)
  })

  it('recoge el Instrumento que el proveedor corrige en un registro ya importado', async () => {
    const { user, cash, instrument } = await seed()
    const other = await db(
      market.createInstrument({ symbol: 'ACME', market: 'NYSE', type: 'stock', currency: 'EUR' }),
    )
    const connection = await run(
      configureIntegration(
        user.id,
        { provider: FAKE_PROVIDER_ID, accountId: cash.id, settings, credentialSecret: secret },
        env,
      ),
    )
    const declaring = (instrumentId: string) =>
      compatible('fake-declared', '2026-02-10T10:00:00.000Z', { instrumentId })
    fake.state.records = [declaring(instrument.id)]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    await run(confirmIntegrationPreview(user.id, preview.id, []))

    fake.state.records = [declaring(other.id)]
    const { counts } = await run(syncIntegration(user.id, connection.id, env))

    expect(counts).toMatchObject({ updated: 1, unchanged: 0 })
    expect(await operations(user.id, connection.id)).toMatchObject([{ instrumentId: other.id }])
  })

  it('una regla recurrente antigua sin cuenta destino no impide sincronizar', async () => {
    const { user, cash, investment, category, instrument } = await seed()
    const connection = await run(
      configureIntegration(
        user.id,
        { provider: FAKE_PROVIDER_ID, accountId: cash.id, settings, credentialSecret: secret },
        env,
      ),
    )
    const preview = await run(previewIntegration(user.id, connection.id, env))
    await run(confirmIntegrationPreview(user.id, preview.id, []))
    const rule = {
      type: 'investment',
      accountId: cash.id,
      destinationAccountId: investment.id,
      categoryId: category.id,
      amount: 500,
      currency: 'EUR',
      frequency: 'yearly',
      startDate: '2026-03-01',
      nextRunDate: '2026-03-01',
      instrumentId: instrument.id,
      side: 'buy',
      units: 10,
      unitPrice: 50,
    }
    const incomplete = await db(recurringRules.create(user.id, { ...rule, name: 'Antigua' }))
    const complete = await db(recurringRules.create(user.id, { ...rule, name: 'Completa' }))
    // Los repositorios ya no dejan guardarla así: las de antes de exigir la cuenta siguen en la base.
    testDb.sqlite
      .prepare('UPDATE recurring_rules SET destination_account_id = NULL WHERE id = ?')
      .run(incomplete.id)
    fake.state.records = [compatible('fake-after-rule', '2026-05-10T10:00:00.000Z')]

    const synced = await run(syncIntegration(user.id, connection.id, env))

    expect(synced.counts).toMatchObject({ created: 1 })
    expect((await occurrences(user.id)).map((item) => item.recurringRuleId)).toEqual([complete.id])
    expect(await db(recurringRules.get(user.id, incomplete.id))).toMatchObject({
      nextRunDate: '2026-03-01',
      lastExecutionDate: null,
    })
  })

  it('cumple con la compra ya importada el vencimiento que aparece después, sin duplicarla', async () => {
    const { user, cash, investment, category, instrument } = await seed()
    const connection = await run(
      configureIntegration(
        user.id,
        { provider: FAKE_PROVIDER_ID, accountId: cash.id, settings, credentialSecret: secret },
        env,
      ),
    )
    fake.state.records = [compatible('fake-early', '2026-03-02T10:00:00.000Z')]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    await run(confirmIntegrationPreview(user.id, preview.id, []))
    const [imported] = await movements(user.id)
    await db(
      recurringRules.create(user.id, {
        name: 'Plan ACME',
        type: 'investment',
        accountId: cash.id,
        destinationAccountId: investment.id,
        categoryId: category.id,
        amount: 100,
        currency: 'EUR',
        frequency: 'yearly',
        startDate: '2026-03-01',
        nextRunDate: '2026-03-01',
        instrumentId: instrument.id,
        side: 'buy',
      }),
    )
    await run(syncIntegration(user.id, connection.id, env))

    expect(await movements(user.id)).toMatchObject([
      { id: imported.id, description: 'Plan ACME', categoryId: category.id, amount: 100.25 },
    ])
    expect(await occurrences(user.id)).toMatchObject([
      { status: 'confirmed', transactionId: imported.id },
    ])
    expect(await links(user.id)).toMatchObject([
      { transactionId: imported.id, reason: 'Ocurrencia recurrente', confidence: 'high' },
    ])
    const settled = await businessChanges(user.id)
    expect(countChangeTypes(settled)).toMatchObject({
      'transaction:update': 1,
      'pendingMovement:update': 1,
      'movementLink:update': 1,
    })
    await run(syncIntegration(user.id, connection.id, env))
    expect(await businessChanges(user.id)).toEqual(settled)
  })

  it('respeta el lease, no avanza el cursor ante un fallo y reintenta de forma idempotente', async () => {
    const { user, cash } = await seed()
    const connection = await run(
      configureIntegration(
        user.id,
        {
          provider: FAKE_PROVIDER_ID,
          accountId: cash.id,
          settings,
          credentialSecret: secret,
        },
        env,
      ),
    )
    const base = compatible('fake-base', '2026-02-01T10:00:00.000Z')
    fake.state.records = [base]
    const preview = await run(previewIntegration(user.id, connection.id, env))
    await run(confirmIntegrationPreview(user.id, preview.id, []))
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-02-01T10:00:00.000Z',
      lastAttemptStatus: 'success',
    })

    expect(
      await db(
        integrations.acquireConnectionLease(
          user.id,
          connection.id,
          'other-run',
          Date.now(),
          60_000,
        ),
      ),
    ).toBe(true)
    fake.state.fetchInputs = []
    await expect(run(syncIntegration(user.id, connection.id, env))).rejects.toThrow('en curso')
    expect(fake.state.fetchInputs).toHaveLength(0)
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-02-01T10:00:00.000Z',
      lastAttemptStatus: 'success',
    })
    await db(integrations.releaseConnectionLease(user.id, connection.id, 'other-run'))

    const retryA = compatible('fake-retry-a', '2026-02-03T10:00:00.000Z', {
      quantity: '1',
      unitPrice: '20',
      fee: '0.1',
      amount: '20.1',
    })
    const retryB = compatible('fake-retry-b', '2026-02-04T10:00:00.000Z', {
      quantity: '2',
      unitPrice: '30',
      fee: '0.2',
      amount: '60.2',
    })
    fake.state.records = [base, retryA, retryB]
    testDb.sqlite.exec(
      "CREATE TRIGGER fail_fake_retry_b BEFORE INSERT ON provider_operations WHEN NEW.external_id = 'fake-retry-b' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END",
    )
    await expect(run(syncIntegration(user.id, connection.id, env))).rejects.toThrow('Reintenta')
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-02-01T10:00:00.000Z',
      lastAttemptStatus: 'failed',
      lastError: 'La sincronización se interrumpió. Reintenta: no se duplicará nada.',
    })
    expect(
      testDb.sqlite
        .prepare('SELECT lock_token FROM integration_connections WHERE id = ?')
        .get(connection.id),
    ).toEqual({ lock_token: null })
    expect(await movements(user.id)).toHaveLength(2)
    expect(await links(user.id)).toHaveLength(2)
    expect(await operations(user.id, connection.id)).toHaveLength(2)
    expect(
      await db(
        integrations.findProviderOperationByExternalId(user.id, connection.id, 'fake-retry-b'),
      ),
    ).toBeUndefined()
    expect(countChangeTypes(await businessChanges(user.id))).toEqual({
      'transaction:create': 2,
      'providerOperation:create': 2,
      'movementLink:create': 2,
    })

    testDb.sqlite.exec('DROP TRIGGER fail_fake_retry_b')
    const resumed = await run(syncIntegration(user.id, connection.id, env))
    expect(resumed).toEqual({
      status: 'success',
      counts: { created: 1, updated: 0, unchanged: 2, skipped: 0 },
    })
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-02-04T10:00:00.000Z',
      lastAttemptStatus: 'success',
      lastError: null,
    })
    expect(await movements(user.id)).toHaveLength(3)
    expect(await links(user.id)).toHaveLength(3)
    expect(await operations(user.id, connection.id)).toHaveLength(3)
    expect(
      await db(
        integrations.findProviderOperationByExternalId(user.id, connection.id, 'fake-retry-b'),
      ),
    ).toMatchObject({ externalId: 'fake-retry-b', compatibility: 'compatible' })
    const changesAfterResume = await businessChanges(user.id)
    expect(countChangeTypes(changesAfterResume)).toEqual({
      'transaction:create': 3,
      'providerOperation:create': 3,
      'movementLink:create': 3,
    })

    const repeated = await run(syncIntegration(user.id, connection.id, env))
    expect(repeated).toEqual({
      status: 'success',
      counts: { created: 0, updated: 0, unchanged: 3, skipped: 0 },
    })
    expect(await businessChanges(user.id)).toHaveLength(changesAfterResume.length)
    expect(await movements(user.id)).toHaveLength(3)
    expect(await links(user.id)).toHaveLength(3)
    expect(await operations(user.id, connection.id)).toHaveLength(3)
    expect(await connectionOf(user.id, connection.id)).toMatchObject({
      cursor: '2026-02-04T10:00:00.000Z',
    })

    const audit = await db(integrations.listIntegrationAudit(user.id, FAKE_PROVIDER_ID))
    expect(audit.map((event) => `${event.action}:${event.outcome}`)).toEqual(
      expect.arrayContaining(['sync:failed', 'sync:success']),
    )
    const serializedAudit = JSON.stringify(audit)
    for (const forbidden of [FAKE_PROVIDER_TOKEN, 'fake-base', 'fake-retry-a', 'fake-retry-b'])
      expect(serializedAudit).not.toContain(forbidden)
  })

  it('manda una operación ambigua a revisión y la resuelve sin duplicar movimientos, vínculos ni cambios', async () => {
    const { user, cash, investment, category, instrument } = await seed()
    const connection = await run(
      configureIntegration(
        user.id,
        {
          provider: FAKE_PROVIDER_ID,
          accountId: cash.id,
          settings,
          credentialSecret: secret,
        },
        env,
      ),
    )
    const base = compatible('fake-base', '2026-02-01T10:00:00.000Z')
    fake.state.records = [base]
    const initialPreview = await run(previewIntegration(user.id, connection.id, env))
    await run(confirmIntegrationPreview(user.id, initialPreview.id, []))

    const rule = (name: string) => ({
      name,
      type: 'investment',
      accountId: cash.id,
      destinationAccountId: investment.id,
      categoryId: category.id,
      amount: 50.5,
      currency: 'EUR',
      frequency: 'yearly',
      startDate: '2026-04-01',
      nextRunDate: '2026-04-01',
      instrumentId: instrument.id,
      side: 'buy',
      units: 1,
      unitPrice: 50,
      fee: 0.5,
      time: '10:00',
    })
    await db(recurringRules.create(user.id, rule('Regla falso A')))
    await db(recurringRules.create(user.id, rule('Regla falso B')))

    const ambiguous = compatible('fake-ambiguous', '2026-04-02T10:00:00.000Z', {
      quantity: '1',
      unitPrice: '50',
      fee: '0.5',
      amount: '50.5',
    })
    fake.state.records = [base, ambiguous]
    const synced = await run(syncIntegration(user.id, connection.id, env))
    expect(synced).toEqual({
      status: 'success',
      counts: { created: 1, updated: 0, unchanged: 1, skipped: 0 },
    })

    let bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(1)
    expect(bootstrap.movementLinks).toHaveLength(1)
    expect(bootstrap.pendingMovements).toHaveLength(2)
    expect(
      bootstrap.pendingMovements.every(
        (occurrence) => occurrence.status === 'pending' && occurrence.transactionId === null,
      ),
    ).toBe(true)
    const reviewed = bootstrap.providerOperations.find(
      (operation) => operation.externalId === 'fake-ambiguous',
    )!
    expect(reviewed).toMatchObject({
      compatibility: 'pending_review',
      compatibilityReason: 'Coincide con varios candidatos.',
      version: 1,
    })
    expect(bootstrap.movementLinks.some((link) => link.providerOperationId === reviewed.id)).toBe(
      false,
    )

    const preview = await run(previewIntegration(user.id, connection.id, env))
    const operation = preview.operations.find(
      (candidate) => candidate.externalId === 'fake-ambiguous',
    )!
    expect(operation).toMatchObject({
      compatibility: 'compatible',
      alreadyImported: false,
      suggestion: 'review',
      requiresResolution: true,
      reviewReason: 'Coincide con varios candidatos.',
    })
    const occurrenceIds = bootstrap.pendingMovements.map((item) => item.id).sort()
    expect(
      operation.candidates
        .map((candidate) => ({ id: candidate.id, kind: candidate.kind }))
        .sort((left, right) => left.id.localeCompare(right.id)),
    ).toEqual(occurrenceIds.map((id) => ({ id, kind: 'recurringOccurrence' as const })))

    await expect(run(confirmIntegrationPreview(user.id, preview.id, []))).rejects.toThrow(
      'duplicados',
    )
    bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(1)
    expect(bootstrap.movementLinks).toHaveLength(1)

    const chosen = operation.candidates[0].id
    const confirmed = await run(
      confirmIntegrationPreview(user.id, preview.id, [
        { externalId: 'fake-ambiguous', occurrenceId: chosen },
      ]),
    )
    expect(confirmed.counts).toEqual({ created: 1, updated: 0, unchanged: 1, skipped: 0 })
    bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(2)
    expect(bootstrap.movementLinks).toHaveLength(2)
    expect(bootstrap.providerOperations).toHaveLength(2)
    const resolved = bootstrap.pendingMovements.find((item) => item.id === chosen)!
    const untouched = bootstrap.pendingMovements.find((item) => item.id !== chosen)!
    expect(resolved).toMatchObject({ status: 'confirmed', version: 2 })
    expect(untouched).toMatchObject({ status: 'pending', transactionId: null, version: 1 })
    const movement = bootstrap.transactions.find((row) => row.id === resolved.transactionId)!
    expect(movement).toMatchObject({
      accountId: cash.id,
      destinationAccountId: investment.id,
      categoryId: category.id,
      type: 'investment',
      date: '2026-04-02',
      time: '12:00:00',
      amount: 50.5,
      currency: 'EUR',
      tradeDetail: {
        instrumentId: instrument.id,
        side: 'buy',
        units: 1,
        unitPrice: 50,
        fee: 0.5,
      },
    })
    const operationAfter = bootstrap.providerOperations.find(
      (candidate) => candidate.externalId === 'fake-ambiguous',
    )!
    expect(operationAfter).toMatchObject({ compatibility: 'compatible', version: 2 })
    expect(
      bootstrap.movementLinks.find((link) => link.providerOperationId === operationAfter.id),
    ).toMatchObject({
      transactionId: movement.id,
      role: 'origin',
      reason: 'Ocurrencia recurrente (resolución explícita)',
      confidence: 'explicit',
    })
    expect(await occurrences(user.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: chosen, status: 'confirmed', version: 2 }),
        expect.objectContaining({ id: untouched.id, status: 'pending', version: 1 }),
      ]),
    )

    const changesAfterResolve = await businessChanges(user.id)
    const repeated = await run(
      confirmIntegrationPreview(user.id, preview.id, [
        { externalId: 'fake-ambiguous', occurrenceId: chosen },
      ]),
    )
    expect(repeated.counts).toEqual({ created: 0, updated: 0, unchanged: 0, skipped: 0 })
    bootstrap = await db(buildBootstrapPayload(user.id))
    expect(bootstrap.transactions).toHaveLength(2)
    expect(bootstrap.movementLinks).toHaveLength(2)
    expect(bootstrap.providerOperations).toHaveLength(2)
    expect(bootstrap.pendingMovements.find((item) => item.id === chosen)).toMatchObject({
      status: 'confirmed',
      transactionId: movement.id,
      version: 2,
    })
    expect(bootstrap.pendingMovements.find((item) => item.id === untouched.id)).toMatchObject({
      status: 'pending',
      transactionId: null,
      version: 1,
    })
    expect(await businessChanges(user.id)).toHaveLength(changesAfterResolve.length)

    const repeatedSync = await run(syncIntegration(user.id, connection.id, env))
    expect(repeatedSync).toEqual({
      status: 'success',
      counts: { created: 0, updated: 0, unchanged: 2, skipped: 0 },
    })
    expect(await businessChanges(user.id)).toHaveLength(changesAfterResolve.length)
    expect(await movements(user.id)).toHaveLength(2)
    expect(await links(user.id)).toHaveLength(2)
    expect(await operations(user.id, connection.id)).toHaveLength(2)
  })
})
