import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as integrations from '../../../../src/db/repositories/integrations'
import * as accounts from '../../../../src/db/repositories/accounts'
import * as market from '../../../../src/db/repositories/market'
import * as transactions from '../../../../src/db/repositories/transactions'
import { runWithDb } from '../../../../src/db/database'
import { createTestDb, type TestDatabase } from '../setup'
import { seedAccount, seedUser } from './fixtures'

const LINKED_AT = '2026-06-15T10:00:00.000Z'

/** SQLite constraint failures arrive wrapped by Drizzle; inspect the whole cause chain. */
async function expectConstraintError(promise: Promise<unknown>, pattern: RegExp) {
  let caught: unknown
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught, 'la operación debía fallar').toBeDefined()
  const messages: string[] = []
  let current: unknown = caught
  const seen = new Set<unknown>()
  while (current && !seen.has(current)) {
    seen.add(current)
    messages.push(current instanceof Error ? current.message : String(current))
    current = current instanceof Error ? current.cause : undefined
  }
  expect(messages.join('\n')).toMatch(pattern)
}

describe('integraciones genéricas repository (#659)', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  async function seedConnection(userId: string, provider = 'broker-a', accountId?: string) {
    return runWithDb(
      testDb.db,
      integrations.createConnection(userId, {
        provider,
        accountId: accountId ?? null,
        cursor: 'cursor-1',
        lastAttemptAt: '2026-06-14T10:00:00.000Z',
        lastAttemptStatus: 'success',
        lastSuccessAt: '2026-06-14T10:00:00.000Z',
        lastCounts: { created: 2, unchanged: 1 },
        needsAttention: false,
      }),
    )
  }

  async function seedOperation(
    userId: string,
    connection: { id: string; provider: string },
    externalId = 'ext-1',
    overrides: Record<string, unknown> = {},
  ) {
    return runWithDb(
      testDb.db,
      integrations.createProviderOperation(userId, {
        connectionId: connection.id,
        provider: connection.provider,
        externalId,
        executedAt: '2026-06-14T09:30:00.000Z',
        timeZone: 'Europe/Madrid',
        side: 'buy',
        symbol: 'ABC',
        quantity: '2.5',
        unitPrice: '12.34',
        fee: '0.5',
        amount: '31.35',
        currency: 'EUR',
        ...overrides,
      }),
    )
  }

  async function seedTransaction(userId: string, accountId: string) {
    return runWithDb(
      testDb.db,
      transactions.create(userId, {
        accountId,
        type: 'expense',
        date: '2026-06-14',
        amount: -31.35,
        currency: 'EUR',
      }),
    )
  }

  it('guarda conexiones con el proveedor como dato y las aísla por usuario', async () => {
    const userA = await seedUser(testDb.db)
    const userB = await seedUser(testDb.db)
    const accountA = await seedAccount(testDb.db, userA.id)
    const accountB = await seedAccount(testDb.db, userB.id)

    const connection = await seedConnection(userA.id, 'broker-a', accountA.id)
    expect(connection).toMatchObject({
      userId: userA.id,
      provider: 'broker-a',
      accountId: accountA.id,
      cursor: 'cursor-1',
      lastAttemptStatus: 'success',
      lastCounts: { created: 2, unchanged: 1 },
      needsAttention: false,
      version: 1,
    })
    expect(connection).not.toHaveProperty('lockToken')
    expect(connection).not.toHaveProperty('lockUntil')
    expect(
      await runWithDb(testDb.db, integrations.getConnection(userB.id, connection.id)),
    ).toBeUndefined()
    expect(await runWithDb(testDb.db, integrations.listConnectionsByUser(userB.id))).toEqual([])

    const noAccount = await seedConnection(userA.id, 'broker-b')
    expect(noAccount.accountId).toBeNull()

    await expect(
      runWithDb(
        testDb.db,
        integrations.createConnection(userA.id, {
          provider: 'broker-c',
          accountId: accountB.id,
        }),
      ),
    ).rejects.toThrow(/no existe o no pertenece al usuario/i)
  })

  it('normaliza los decimales canónicos y guarda registro externo sin Movimiento', async () => {
    const user = await seedUser(testDb.db)
    const connection = await seedConnection(user.id)
    const instrument = await runWithDb(
      testDb.db,
      market.createInstrument({ symbol: 'ABC', market: '', type: 'etf', currency: 'EUR' }),
    )

    const operation = await seedOperation(user.id, connection, 'ext-decimal', {
      quantity: '2.5000',
      unitPrice: '0.0000123400',
      fee: '0.02789334395',
      amount: '31.3500',
      instrumentId: instrument.id,
      symbol: null,
    })

    expect(operation).toMatchObject({
      userId: user.id,
      connectionId: connection.id,
      provider: connection.provider,
      externalId: 'ext-decimal',
      instrumentId: instrument.id,
      quantity: '2.5',
      unitPrice: '0.00001234',
      fee: '0.02789334395',
      amount: '31.35',
      compatibility: 'compatible',
      compatibilityReason: null,
      version: 1,
    })
    expect(
      await runWithDb(
        testDb.db,
        integrations.findProviderOperationByExternalId(user.id, connection.id, 'ext-decimal'),
      ),
    ).toEqual(operation)
    expect(await runWithDb(testDb.db, integrations.listMovementLinksByUser(user.id))).toEqual([])
  })

  it('impide duplicados por conexión y externalId, pero el mismo id vale en otra conexión', async () => {
    const user = await seedUser(testDb.db)
    const connection = await seedConnection(user.id, 'broker-a')
    const otherConnection = await seedConnection(user.id, 'broker-b')
    await seedOperation(user.id, connection, 'shared-ext')

    await expectConstraintError(seedOperation(user.id, connection, 'shared-ext'), /unique/i)
    const sameIdElsewhere = await seedOperation(user.id, otherConnection, 'shared-ext')
    expect(sameIdElsewhere.connectionId).toBe(otherConnection.id)
  })

  it('exige los campos canónicos y el motivo según la compatibilidad', async () => {
    const user = await seedUser(testDb.db)
    const connection = await seedConnection(user.id)

    await expectConstraintError(
      seedOperation(user.id, connection, 'missing-currency', { currency: null }),
      /check/i,
    )
    await expectConstraintError(
      seedOperation(user.id, connection, 'incompatible-no-reason', {
        compatibility: 'incompatible',
        executedAt: null,
        timeZone: null,
        side: null,
        symbol: null,
        quantity: null,
        unitPrice: null,
        fee: null,
        amount: null,
        currency: null,
      }),
      /check/i,
    )

    const incompatible = await seedOperation(user.id, connection, 'incompatible-ok', {
      compatibility: 'incompatible',
      compatibilityReason: 'Operación no soportada por el contrato.',
      executedAt: null,
      timeZone: null,
      side: null,
      symbol: null,
      quantity: null,
      unitPrice: null,
      fee: null,
      amount: null,
      currency: null,
    })
    expect(incompatible).toMatchObject({
      compatibility: 'incompatible',
      compatibilityReason: 'Operación no soportada por el contrato.',
      executedAt: null,
    })

    const review = await seedOperation(user.id, connection, 'review', {
      compatibility: 'pending_review',
      compatibilityReason: 'Coincide con varias ocurrencias.',
    })
    expect(review.compatibility).toBe('pending_review')

    const corrected = await runWithDb(
      testDb.db,
      integrations.updateProviderOperation(user.id, review.id, {
        compatibility: 'compatible',
        compatibilityReason: null,
        quantity: '3.000',
      }),
    )
    expect(corrected).toMatchObject({
      id: review.id,
      compatibility: 'compatible',
      compatibilityReason: null,
      quantity: '3',
      version: 2,
    })
  })

  it('vincula 1:1 Movimiento y registro externo, con rol y motivo, sin vínculos dobles', async () => {
    const user = await seedUser(testDb.db)
    const other = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    const transaction = await seedTransaction(user.id, account.id)
    const otherTransaction = await seedTransaction(user.id, account.id)
    const connection = await seedConnection(user.id)
    const otherConnection = await seedConnection(user.id, 'broker-b')
    const operation = await seedOperation(user.id, connection, 'ext-1')
    const secondOperation = await seedOperation(user.id, connection, 'ext-2')

    const link = await runWithDb(
      testDb.db,
      integrations.createMovementLink(user.id, {
        provider: connection.provider,
        connectionId: connection.id,
        providerOperationId: operation.id,
        transactionId: transaction.id,
        role: 'mirror',
        reason: 'Enlace manual',
        confidence: '0.95',
        linkedAt: LINKED_AT,
      }),
    )
    expect(link).toMatchObject({
      provider: connection.provider,
      connectionId: connection.id,
      providerOperationId: operation.id,
      transactionId: transaction.id,
      role: 'mirror',
      reason: 'Enlace manual',
      confidence: '0.95',
      linkedAt: LINKED_AT,
      version: 1,
    })
    expect(
      await runWithDb(
        testDb.db,
        integrations.getMovementLinkByTransactionId(user.id, transaction.id),
      ),
    ).toEqual(link)
    expect(
      await runWithDb(
        testDb.db,
        integrations.getMovementLinkByProviderOperationId(user.id, operation.id),
      ),
    ).toEqual(link)

    await expect(
      runWithDb(
        testDb.db,
        integrations.createMovementLink(user.id, {
          provider: connection.provider,
          connectionId: connection.id,
          providerOperationId: secondOperation.id,
          transactionId: transaction.id,
        }),
      ),
    ).rejects.toThrow(/ya tiene un registro externo vinculado/i)
    await expect(
      runWithDb(
        testDb.db,
        integrations.createMovementLink(user.id, {
          provider: connection.provider,
          connectionId: connection.id,
          providerOperationId: operation.id,
          transactionId: otherTransaction.id,
        }),
      ),
    ).rejects.toThrow(/ya está vinculado/i)
    await expect(
      runWithDb(
        testDb.db,
        integrations.createMovementLink(user.id, {
          provider: otherConnection.provider,
          connectionId: otherConnection.id,
          providerOperationId: secondOperation.id,
          transactionId: otherTransaction.id,
        }),
      ),
    ).rejects.toThrow(/no coincide con el proveedor y conexión/i)
    await expect(
      runWithDb(
        testDb.db,
        integrations.createMovementLink(other.id, {
          provider: connection.provider,
          connectionId: connection.id,
          providerOperationId: operation.id,
          transactionId: otherTransaction.id,
        }),
      ),
    ).rejects.toThrow(/no existe o no pertenece al usuario/i)

    const updated = await runWithDb(
      testDb.db,
      integrations.updateMovementLink(user.id, link.id, { role: 'origin', reason: null }, 1),
    )
    expect(updated).toMatchObject({ id: link.id, role: 'origin', reason: null, version: 2 })
  })

  it('protege el Movimiento vinculado y borra vínculos en cascada sin perder la otra parte', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    const transaction = await seedTransaction(user.id, account.id)
    const connection = await seedConnection(user.id, 'broker-a', account.id)
    const operation = await seedOperation(user.id, connection, 'ext-1')
    await runWithDb(
      testDb.db,
      integrations.createMovementLink(user.id, {
        provider: connection.provider,
        connectionId: connection.id,
        providerOperationId: operation.id,
        transactionId: transaction.id,
        linkedAt: LINKED_AT,
      }),
    )

    await expect(
      runWithDb(
        testDb.db,
        transactions.update(user.id, transaction.id, { amount: -1, description: 'Cambio' }, 1),
      ),
    ).rejects.toThrow(/gobierna los campos financieros/i)
    const localEdit = await runWithDb(
      testDb.db,
      transactions.update(user.id, transaction.id, { description: 'Local' }, 1),
    )
    expect(localEdit).toMatchObject({ id: transaction.id, description: 'Local', version: 2 })
    await expect(
      runWithDb(testDb.db, transactions.remove(user.id, transaction.id, 2)),
    ).rejects.toThrow(/No se puede borrar un movimiento con vínculo externo/i)

    // The account still backs a connection: repository guard and raw FK both refuse.
    await expect(runWithDb(testDb.db, accounts.remove(user.id, account.id))).rejects.toThrow(
      /datos asociados/i,
    )
    expect(() =>
      testDb.sqlite.prepare('DELETE FROM accounts WHERE id = ?').run(account.id),
    ).toThrow(/foreign key/i)

    testDb.sqlite.prepare('DELETE FROM integration_connections WHERE id = ?').run(connection.id)
    expect(
      await runWithDb(testDb.db, integrations.getConnection(user.id, connection.id)),
    ).toBeUndefined()
    expect(await runWithDb(testDb.db, integrations.listProviderOperationsByUser(user.id))).toEqual(
      [],
    )
    expect(await runWithDb(testDb.db, integrations.listMovementLinksByUser(user.id))).toEqual([])
    expect(await runWithDb(testDb.db, transactions.get(user.id, transaction.id))).toBeDefined()

    // Deleting a provider operation cascades its link and keeps the movement.
    const secondConnection = await seedConnection(user.id, 'broker-b')
    const secondOperation = await seedOperation(user.id, secondConnection, 'ext-2')
    await runWithDb(
      testDb.db,
      integrations.createMovementLink(user.id, {
        provider: secondConnection.provider,
        connectionId: secondConnection.id,
        providerOperationId: secondOperation.id,
        transactionId: transaction.id,
        linkedAt: LINKED_AT,
      }),
    )
    await runWithDb(testDb.db, integrations.removeProviderOperation(user.id, secondOperation.id, 1))
    expect(await runWithDb(testDb.db, integrations.listMovementLinksByUser(user.id))).toEqual([])
    expect(await runWithDb(testDb.db, transactions.get(user.id, transaction.id))).toBeDefined()

    // Direct deletion of the movement cascades the link and keeps the external record.
    const thirdOperation = await seedOperation(user.id, secondConnection, 'ext-3')
    await runWithDb(
      testDb.db,
      integrations.createMovementLink(user.id, {
        provider: secondConnection.provider,
        connectionId: secondConnection.id,
        providerOperationId: thirdOperation.id,
        transactionId: transaction.id,
        linkedAt: LINKED_AT,
      }),
    )
    testDb.sqlite.prepare('DELETE FROM transactions WHERE id = ?').run(transaction.id)
    expect(
      await runWithDb(testDb.db, integrations.getProviderOperation(user.id, thirdOperation.id)),
    ).toBeDefined()
    expect(
      testDb.sqlite
        .prepare('SELECT * FROM movement_links WHERE provider_operation_id = ?')
        .all(thirdOperation.id),
    ).toEqual([])

    // Clean foreign keys: no orphaned rows remain in the other tables.
    expect(
      testDb.sqlite
        .prepare(
          'SELECT external_id FROM provider_operations WHERE user_id = ? ORDER BY external_id',
        )
        .all(user.id),
    ).toEqual([{ external_id: 'ext-3' }])
    expect(
      testDb.sqlite
        .prepare('SELECT provider FROM integration_connections WHERE user_id = ?')
        .all(user.id),
    ).toEqual([{ provider: 'broker-b' }])
  })
})
