import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { seedAccount, seedCategory, seedUser } from './repositories/fixtures'
import { createTestDb, type TestDatabase } from './setup'

type Sqlite = TestDatabase['sqlite']

const NOW = '2026-09-13T00:00:00.000Z'

function hasUniqueIndex(sqlite: Sqlite, table: string, columns: readonly string[]): boolean {
  const indexes = sqlite.prepare(`PRAGMA index_list(${table})`).all() as Array<{
    name: string
    unique: number
  }>
  return indexes.some((index) => {
    if (index.unique !== 1) {
      return false
    }
    const indexColumns = sqlite.prepare(`PRAGMA index_info(${index.name})`).all() as Array<{
      seqno: number
      name: string
    }>
    return indexColumns.map((column) => column.name).join('\u0000') === columns.join('\u0000')
  })
}

function insertBudget(
  sqlite: Sqlite,
  values: { id: string; userId: string; categoryId: string },
): void {
  sqlite
    .prepare(
      `INSERT INTO budget_entries
        (id, user_id, category_id, year, month, amount_minor, currency,
         created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(values.id, values.userId, values.categoryId, 2026, 3, 1000, 'EUR', NOW, NOW, 1)
}

function insertSnapshot(sqlite: Sqlite, values: { id: string; userId: string }): void {
  sqlite
    .prepare(
      `INSERT INTO wealth_snapshots
        (id, user_id, snapshot_date, year, month, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(values.id, values.userId, '2026-03-31', 2026, 3, NOW, NOW, 1)
}

function insertRule(sqlite: Sqlite, values: { id: string; userId: string; accountId: string }) {
  sqlite
    .prepare(
      `INSERT INTO recurring_rules
        (id, user_id, name, type, account_id, category_id, amount_minor,
         currency, frequency, next_run_date, status, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.id,
      values.userId,
      'Regla',
      'expense',
      values.accountId,
      null,
      1000,
      'EUR',
      'monthly',
      '2026-04-01',
      'active',
      NOW,
      NOW,
      1,
    )
}

function insertPending(
  sqlite: Sqlite,
  values: {
    id: string
    userId: string
    accountId: string
    ruleId: string
    dueDate?: string
    status?: string
    transactionId?: string | null
  },
) {
  sqlite
    .prepare(
      `INSERT INTO pending_movements
        (id, user_id, recurring_rule_id, account_id, category_id,
         amount_minor, currency, due_date, status, created_at, updated_at, version,
         transaction_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.id,
      values.userId,
      values.ruleId,
      values.accountId,
      null,
      1000,
      'EUR',
      values.dueDate ?? '2026-04-01',
      values.status ?? 'pending',
      NOW,
      NOW,
      1,
      values.transactionId ?? null,
    )
}

function insertTransaction(
  sqlite: Sqlite,
  values: { id: string; userId: string; accountId: string; categoryId?: string },
): void {
  sqlite
    .prepare(
      `INSERT INTO transactions
        (id, user_id, account_id, category_id, type, date, description,
         amount_minor, currency, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      values.id,
      values.userId,
      values.accountId,
      values.categoryId ?? null,
      'expense',
      '2026-03-15',
      'Schema test',
      1000,
      'EUR',
      NOW,
      NOW,
      1,
    )
}

describe('schema integrity contract', () => {
  let testDb: TestDatabase

  beforeEach(() => {
    testDb = createTestDb()
  })

  afterEach(() => {
    testDb.close()
  })

  it('ties every financial table to users, so no row can miss its owner', () => {
    // Better Auth's own tables (auth_*) hang off auth_user instead.
    const tables = (
      testDb.sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'auth_%'",
        )
        .all() as Array<{ name: string }>
    ).map((row) => row.name)
    const owned = tables.filter((table) =>
      (
        testDb.sqlite.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name: string }>
      ).some((column) => column.name === 'user_id'),
    )

    expect(owned).toContain('issue_reports')
    for (const table of owned) {
      const keys = testDb.sqlite.prepare(`PRAGMA foreign_key_list('${table}')`).all() as Array<{
        from: string
        table: string
      }>
      expect(
        keys.some((key) => key.from === 'user_id' && key.table === 'users'),
        `${table}.user_id should reference users`,
      ).toBe(true)
    }
  })

  it('declares every natural key as UNIQUE', () => {
    const expectedUniqueKeys: Array<[string, readonly string[]]> = [
      ['user_identities', ['provider', 'subject']],
      ['budget_entries', ['user_id', 'category_id', 'year', 'month']],
      ['goals', ['user_id', 'key']],
      ['wealth_snapshots', ['user_id', 'year', 'month']],
      ['integration_credentials', ['user_id', 'provider']],
      ['stockevents_symbol_mappings', ['user_id', 'stockevents_symbol']],
      ['user_instruments', ['user_id', 'instrument_id']],
      ['market_instruments', ['normalized_symbol', 'market']],
      ['provider_operations', ['connection_id', 'external_id']],
      ['movement_links', ['transaction_id']],
      ['movement_links', ['provider_operation_id']],
      ['pending_movements', ['user_id', 'recurring_rule_id', 'due_date']],
      ['pending_movements', ['transaction_id']],
      ['transactions', ['user_id', 'subscription_id', 'subscription_charge_date']],
    ]

    for (const [table, columns] of expectedUniqueKeys) {
      expect(
        hasUniqueIndex(testDb.sqlite, table, columns),
        `${table} should have a UNIQUE index on (${columns.join(', ')})`,
      ).toBe(true)
    }
  })

  it('rejects two budget entries for the same category, year and month', async () => {
    const user = await seedUser(testDb.db)
    const category = await seedCategory(testDb.db, user.id)
    insertBudget(testDb.sqlite, {
      id: 'budget-natural-one',
      userId: user.id,
      categoryId: category.id,
    })

    expect(() =>
      insertBudget(testDb.sqlite, {
        id: 'budget-natural-two',
        userId: user.id,
        categoryId: category.id,
      }),
    ).toThrow(/unique/i)
  })

  it('rejects two wealth snapshots for the same year and month', async () => {
    const user = await seedUser(testDb.db)
    insertSnapshot(testDb.sqlite, { id: 'snapshot-natural-one', userId: user.id })

    expect(() =>
      insertSnapshot(testDb.sqlite, { id: 'snapshot-natural-two', userId: user.id }),
    ).toThrow(/unique/i)
  })

  it('cascades an investment operation when its movement is deleted', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    insertTransaction(testDb.sqlite, {
      id: 'transaction-cascade',
      userId: user.id,
      accountId: account.id,
    })
    testDb.sqlite
      .prepare(
        `INSERT INTO market_instruments
          (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('instrument-cascade', 'TEST', 'TEST', '', null, null, null, 'etf', 'EUR', NOW, NOW)
    testDb.sqlite
      .prepare(
        `INSERT INTO investment_trade_details
          (id, user_id, transaction_id, instrument_id, side, quantity, unit_price,
           fee_minor, currency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'trade-detail-cascade',
        user.id,
        'transaction-cascade',
        'instrument-cascade',
        'buy',
        '1',
        '10',
        0,
        'EUR',
        NOW,
        NOW,
      )

    expect(() =>
      testDb.sqlite.prepare('DELETE FROM transactions WHERE id = ?').run('transaction-cascade'),
    ).not.toThrow()
    expect(
      testDb.sqlite
        .prepare('SELECT COUNT(*) AS count FROM investment_trade_details WHERE transaction_id = ?')
        .get('transaction-cascade'),
    ).toEqual({ count: 0 })
  })

  it('cascades snapshot balances when their wealth snapshot is deleted', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    insertSnapshot(testDb.sqlite, { id: 'snapshot-cascade', userId: user.id })
    testDb.sqlite
      .prepare(
        `INSERT INTO snapshot_balances
          (id, user_id, snapshot_id, account_id, balance_minor, currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('snapshot-balance-cascade', user.id, 'snapshot-cascade', account.id, 1000, 'EUR', NOW)

    expect(() =>
      testDb.sqlite.prepare('DELETE FROM wealth_snapshots WHERE id = ?').run('snapshot-cascade'),
    ).not.toThrow()
    expect(
      testDb.sqlite
        .prepare('SELECT COUNT(*) AS count FROM snapshot_balances WHERE snapshot_id = ?')
        .get('snapshot-cascade'),
    ).toEqual({ count: 0 })
  })

  it('cascades contribution allocations when their contribution is deleted', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    testDb.sqlite
      .prepare(
        `INSERT INTO contributions
          (id, user_id, date, amount_minor, currency, portfolio_date,
           portfolio_value_minor, flow_minor, created_at, updated_at, version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'contribution-cascade',
        user.id,
        '2026-03-01',
        1000,
        'EUR',
        null,
        null,
        null,
        NOW,
        NOW,
        1,
      )
    testDb.sqlite
      .prepare(
        `INSERT INTO contribution_allocations
          (id, user_id, contribution_id, account_id, amount_minor, currency, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run('allocation-cascade', user.id, 'contribution-cascade', account.id, 1000, 'EUR', NOW)

    expect(() =>
      testDb.sqlite.prepare('DELETE FROM contributions WHERE id = ?').run('contribution-cascade'),
    ).not.toThrow()
    expect(
      testDb.sqlite
        .prepare('SELECT COUNT(*) AS count FROM contribution_allocations WHERE contribution_id = ?')
        .get('contribution-cascade'),
    ).toEqual({ count: 0 })
  })

  it('rejects two occurrences for the same rule and due date, and two occurrences linked to one movement', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    insertRule(testDb.sqlite, { id: 'rule-natural', userId: user.id, accountId: account.id })
    insertPending(testDb.sqlite, {
      id: 'pending-natural-one',
      userId: user.id,
      accountId: account.id,
      ruleId: 'rule-natural',
    })

    expect(() =>
      insertPending(testDb.sqlite, {
        id: 'pending-natural-two',
        userId: user.id,
        accountId: account.id,
        ruleId: 'rule-natural',
      }),
    ).toThrow(/unique/i)

    insertRule(testDb.sqlite, { id: 'rule-other', userId: user.id, accountId: account.id })
    insertTransaction(testDb.sqlite, {
      id: 'transaction-occurrence',
      userId: user.id,
      accountId: account.id,
    })
    testDb.sqlite
      .prepare('UPDATE pending_movements SET status = ?, transaction_id = ? WHERE id = ?')
      .run('confirmed', 'transaction-occurrence', 'pending-natural-one')
    expect(() =>
      insertPending(testDb.sqlite, {
        id: 'pending-linked-twice',
        userId: user.id,
        accountId: account.id,
        ruleId: 'rule-other',
        dueDate: '2026-05-01',
        status: 'confirmed',
        transactionId: 'transaction-occurrence',
      }),
    ).toThrow(/unique/i)
  })

  it('rejects an occurrence linked to a missing movement and clears the link when the movement is deleted (#656)', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    insertRule(testDb.sqlite, { id: 'rule-link', userId: user.id, accountId: account.id })
    expect(() =>
      insertPending(testDb.sqlite, {
        id: 'pending-dangling',
        userId: user.id,
        accountId: account.id,
        ruleId: 'rule-link',
        status: 'confirmed',
        transactionId: 'missing-transaction',
      }),
    ).toThrow(/foreign key/i)

    insertTransaction(testDb.sqlite, {
      id: 'transaction-link',
      userId: user.id,
      accountId: account.id,
    })
    insertPending(testDb.sqlite, {
      id: 'pending-linked',
      userId: user.id,
      accountId: account.id,
      ruleId: 'rule-link',
      status: 'confirmed',
      transactionId: 'transaction-link',
    })
    expect(() =>
      testDb.sqlite.prepare('DELETE FROM transactions WHERE id = ?').run('transaction-link'),
    ).not.toThrow()
    expect(
      testDb.sqlite
        .prepare('SELECT transaction_id FROM pending_movements WHERE id = ?')
        .get('pending-linked'),
    ).toEqual({ transaction_id: null })
  })

  it('does not cascade-delete occurrences when their recurring rule is deleted; preserves the row (#656)', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    insertRule(testDb.sqlite, { id: 'rule-cascade', userId: user.id, accountId: account.id })
    insertPending(testDb.sqlite, {
      id: 'pending-cascade',
      userId: user.id,
      accountId: account.id,
      ruleId: 'rule-cascade',
    })

    expect(() =>
      testDb.sqlite.prepare('DELETE FROM recurring_rules WHERE id = ?').run('rule-cascade'),
    ).not.toThrow()
    expect(
      testDb.sqlite
        .prepare('SELECT recurring_rule_id FROM pending_movements WHERE id = ?')
        .get('pending-cascade'),
    ).toEqual({ recurring_rule_id: null })
  })

  it('does not cascade-delete independent category references', async () => {
    const user = await seedUser(testDb.db)
    const account = await seedAccount(testDb.db, user.id)
    const category = await seedCategory(testDb.db, user.id)
    insertTransaction(testDb.sqlite, {
      id: 'transaction-independent-reference',
      userId: user.id,
      accountId: account.id,
      categoryId: category.id,
    })

    expect(() =>
      testDb.sqlite.prepare('DELETE FROM categories WHERE id = ?').run(category.id),
    ).toThrow(/foreign key/i)
    expect(
      testDb.sqlite
        .prepare('SELECT COUNT(*) AS count FROM transactions WHERE id = ?')
        .get('transaction-independent-reference'),
    ).toEqual({ count: 1 })
  })
})
