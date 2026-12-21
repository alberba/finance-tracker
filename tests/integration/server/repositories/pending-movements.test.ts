import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as accountsRepo from '../../../../src/db/repositories/accounts'
import * as marketRepo from '../../../../src/db/repositories/market'
import * as pendingMovementsRepo from '../../../../src/db/repositories/pending-movements'
import * as recurringRulesRepo from '../../../../src/db/repositories/recurring-rules'
import { createTestDb, type TestDatabase } from '../setup'
import { seedUser } from './fixtures'
import { runWithDb } from '../../../../src/db/database'

async function seedRule(db: TestDatabase['db'], userId: string) {
  return runWithDb(
    db,
    recurringRulesRepo.create(userId, {
      name: 'Alquiler',
      type: 'expense',
      amount: 750,
      currency: 'EUR',
      frequency: 'monthly',
    }),
  )
}

describe('pending-movements repository', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  it('rejects creating a pending movement for a non-existent rule (ownership guard, formerly a raw FK violation)', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.create(user.id, {
          recurringRuleId: 'does-not-exist',
          amount: 1,
          currency: 'EUR',
          dueDate: '2026-02-01',
        }),
      ),
    ).rejects.toThrow(/no existe o no pertenece al usuario/i)
  })

  it('enforces cross-user isolation', async () => {
    const { db } = testDb
    const userA = await seedUser(db)
    const userB = await seedUser(db)
    const rule = await seedRule(db, userA.id)
    const created = await runWithDb(
      db,
      pendingMovementsRepo.create(userA.id, {
        recurringRuleId: rule.id,
        amount: 750,
        currency: 'EUR',
        dueDate: '2026-02-01',
      }),
    )

    expect(await runWithDb(db, pendingMovementsRepo.get(userB.id, created.id))).toBeUndefined()
    expect(await runWithDb(db, pendingMovementsRepo.listByUser(userB.id))).toHaveLength(0)
  })

  it('stores and round-trips the instrument and a sub-cent unit price exactly on create and edit', async () => {
    const { db, sqlite } = testDb
    const user = await seedUser(db)
    const rule = await seedRule(db, user.id)
    const investmentAccount = await runWithDb(
      db,
      accountsRepo.create(user.id, {
        name: 'Broker',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const instrument = await runWithDb(
      db,
      marketRepo.createInstrument({
        symbol: 'SHIB',
        market: 'cripto',
        type: 'crypto',
        currency: 'EUR',
      }),
    )
    const created = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        recurringRuleId: rule.id,
        destinationAccountId: investmentAccount.id,
        amount: 24.68,
        currency: 'EUR',
        dueDate: '2026-02-01',
        type: 'investment',
        instrumentId: instrument.id,
        side: 'buy',
        units: 2_000_000,
        unitPrice: 0.00001234,
        fee: 0.5,
      }),
    )

    expect(created.unitPrice).toBe(0.00001234)
    expect(created.instrumentId).toBe(instrument.id)
    expect(created.fee).toBe(0.5)
    expect(
      sqlite
        .prepare('SELECT unit_price, fee_minor, amount_minor FROM pending_movements WHERE id = ?')
        .get(created.id),
    ).toEqual({
      unit_price: '0.00001234',
      fee_minor: 50,
      amount_minor: 2468,
    })

    const edited = await runWithDb(
      db,
      pendingMovementsRepo.update(user.id, created.id, {
        unitPrice: 0.000012345678,
      }),
    )
    expect(edited?.unitPrice).toBe(0.000012345678)
    expect(edited?.instrumentId).toBe(instrument.id)
    expect(
      sqlite.prepare('SELECT unit_price FROM pending_movements WHERE id = ?').get(created.id),
    ).toEqual({
      unit_price: '0.000012345678',
    })
  })

  it('rejects an investment pending without a catalog instrument or investment destination', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const rule = await seedRule(db, user.id)
    const cash = await runWithDb(
      db,
      accountsRepo.create(user.id, {
        name: 'Corriente',
        kind: 'cash',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const investment = await runWithDb(
      db,
      accountsRepo.create(user.id, {
        name: 'Broker',
        kind: 'investment',
        currency: 'EUR',
        openingBalance: 0,
      }),
    )
    const instrument = await runWithDb(
      db,
      marketRepo.createInstrument({
        symbol: 'VWCE',
        market: 'XETRA',
        type: 'etf',
        currency: 'EUR',
      }),
    )

    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.create(user.id, {
          recurringRuleId: rule.id,
          accountId: cash.id,
          destinationAccountId: investment.id,
          amount: 100,
          currency: 'EUR',
          dueDate: '2026-03-01',
          type: 'investment',
        }),
      ),
    ).rejects.toThrow(/instrumento/i)

    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.create(user.id, {
          recurringRuleId: rule.id,
          accountId: cash.id,
          instrumentId: instrument.id,
          amount: 100,
          currency: 'EUR',
          dueDate: '2026-03-01',
          type: 'investment',
        }),
      ),
    ).rejects.toThrow(/cuenta destino/i)
  })
})
