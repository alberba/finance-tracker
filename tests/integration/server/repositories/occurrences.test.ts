import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as accountsRepo from '../../../../src/db/repositories/accounts'
import * as pendingMovementsRepo from '../../../../src/db/repositories/pending-movements'
import * as recurringRulesRepo from '../../../../src/db/repositories/recurring-rules'
import * as transactionsRepo from '../../../../src/db/repositories/transactions'
import { runWithDb } from '../../../../src/db/database'
import { createTestDb, type TestDatabase } from '../setup'
import { seedUser } from './fixtures'

async function seedRuleAndAccount(db: TestDatabase['db'], userId: string) {
  const account = await runWithDb(
    db,
    accountsRepo.create(userId, {
      name: 'Corriente',
      kind: 'cash',
      currency: 'EUR',
      openingBalance: 0,
    }),
  )
  const category = await runWithDb(
    db,
    accountsRepo.createCategory(userId, { name: 'Vivienda', kind: 'expense' }),
  )
  const rule = await runWithDb(
    db,
    recurringRulesRepo.create(userId, {
      name: 'Alquiler',
      type: 'expense',
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      frequency: 'monthly',
      startDate: '2026-01-01',
      nextRunDate: '2026-04-01',
    }),
  )
  return { account, category, rule }
}

describe('occurrences repository (#656)', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  it('a duplicate create or ensure returns the canonical occurrence without inserting another', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const { account, category, rule } = await seedRuleAndAccount(db, user.id)
    const input = {
      recurringRuleId: rule.id,
      accountId: account.id,
      categoryId: category.id,
      amount: 900,
      currency: 'EUR',
      dueDate: '2026-04-01',
      type: 'expense',
      description: 'Alquiler',
    }

    const first = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, { ...input, id: 'occ-a' }),
    )
    const duplicate = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, { ...input, id: 'occ-b' }),
    )
    const ensured = await runWithDb(
      db,
      pendingMovementsRepo.ensure(user.id, { ...input, id: 'occ-c' }),
    )

    expect(duplicate.id).toBe(first.id)
    expect(ensured).toMatchObject({ created: false, occurrence: { id: first.id } })
    expect(await runWithDb(db, pendingMovementsRepo.listByUser(user.id))).toHaveLength(1)
    expect(
      await runWithDb(db, pendingMovementsRepo.findByNaturalKey(user.id, rule.id, '2026-04-01')),
    ).toMatchObject({ id: 'occ-a' })
    // Repeating ensure on an already canonical occurrence is also a no-op.
    expect(
      await runWithDb(db, pendingMovementsRepo.ensure(user.id, { ...input, id: 'occ-d' })),
    ).toMatchObject({ created: false, occurrence: { id: first.id } })
  })

  it('deleting a rule removes open unfulfilled occurrences but keeps fulfilled history and its snapshot', async () => {
    const { db, sqlite } = testDb
    const user = await seedUser(db)
    const { account, category, rule } = await seedRuleAndAccount(db, user.id)
    const transaction = await runWithDb(
      db,
      transactionsRepo.create(user.id, {
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-04-01',
        amount: -900,
        currency: 'EUR',
        description: 'Alquiler',
      }),
    )
    const fulfilled = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-fulfilled',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-04-01',
        type: 'expense',
        description: 'Alquiler',
        transactionId: transaction.id,
        status: 'confirmed',
      }),
    )
    await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-open',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-05-01',
        type: 'expense',
        description: 'Alquiler',
      }),
    )

    // Editing the rule does not rewrite the occurrence's snapshot/template.
    await runWithDb(
      db,
      recurringRulesRepo.update(user.id, rule.id, {
        name: 'Alquiler subido',
        amount: 1200,
      }),
    )
    const afterEdit = await runWithDb(db, pendingMovementsRepo.get(user.id, 'occ-fulfilled'))
    const snapshotBeforeDelete = fulfilled.ruleSnapshot
    expect(snapshotBeforeDelete).toContain('Alquiler')
    expect(afterEdit).toMatchObject({
      amount: 900,
      description: 'Alquiler',
      ruleSnapshot: snapshotBeforeDelete,
    })

    expect(await runWithDb(db, recurringRulesRepo.remove(user.id, rule.id))).toBe(true)

    expect(await runWithDb(db, pendingMovementsRepo.get(user.id, 'occ-open'))).toBeUndefined()
    const preserved = await runWithDb(db, pendingMovementsRepo.get(user.id, 'occ-fulfilled'))
    expect(preserved).toMatchObject({
      id: 'occ-fulfilled',
      status: 'confirmed',
      transactionId: transaction.id,
      amount: 900,
      description: 'Alquiler',
      ruleSnapshot: snapshotBeforeDelete,
      recurringRuleId: null,
    })
    expect(
      sqlite
        .prepare('SELECT recurring_rule_id FROM pending_movements WHERE id = ?')
        .get('occ-fulfilled'),
    ).toEqual({ recurring_rule_id: null })
  })

  it('keeps one occurrence per movement, rejects dangling links and cleans the link when the movement is deleted', async () => {
    const { db } = testDb
    const user = await seedUser(db)
    const { account, category, rule } = await seedRuleAndAccount(db, user.id)
    const transaction = await runWithDb(
      db,
      transactionsRepo.create(user.id, {
        accountId: account.id,
        categoryId: category.id,
        type: 'expense',
        date: '2026-04-01',
        amount: -900,
        currency: 'EUR',
      }),
    )
    const first = await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-1',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-04-01',
        type: 'expense',
      }),
    )
    await runWithDb(
      db,
      pendingMovementsRepo.create(user.id, {
        id: 'occ-2',
        recurringRuleId: rule.id,
        accountId: account.id,
        categoryId: category.id,
        amount: 900,
        currency: 'EUR',
        dueDate: '2026-05-01',
        type: 'expense',
      }),
    )

    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.update(user.id, first.id, {
          transactionId: 'missing-transaction',
          status: 'confirmed',
        }),
      ),
    ).rejects.toThrow(/no existe/i)

    const confirmed = await runWithDb(
      db,
      pendingMovementsRepo.update(user.id, first.id, {
        transactionId: transaction.id,
        status: 'confirmed',
      }),
    )
    expect(confirmed).toMatchObject({ status: 'confirmed', transactionId: transaction.id })

    await expect(
      runWithDb(
        db,
        pendingMovementsRepo.update(user.id, 'occ-2', {
          transactionId: transaction.id,
          status: 'confirmed',
        }),
      ),
    ).rejects.toThrow(/ya está vinculado/i)
    await expect(runWithDb(db, pendingMovementsRepo.remove(user.id, first.id))).rejects.toThrow(
      /cumplida/i,
    )

    await runWithDb(db, transactionsRepo.remove(user.id, transaction.id))
    expect(await runWithDb(db, pendingMovementsRepo.get(user.id, first.id))).toMatchObject({
      transactionId: null,
      status: 'pending',
    })
  })
})
