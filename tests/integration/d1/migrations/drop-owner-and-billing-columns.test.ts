import { afterEach, describe, expect, it } from 'vitest'

import { createTestDb, type TestDatabase } from '../setup'

function columnNames(testDb: TestDatabase, table: string): string[] {
  return (
    testDb.sqlite.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name: string }>
  ).map((column) => column.name)
}

describe('migración que borra las columnas heredadas sin uso', () => {
  let testDb: TestDatabase

  afterEach(() => {
    testDb.close()
  })

  it('users ya no tiene is_legacy_owner', () => {
    testDb = createTestDb()

    expect(columnNames(testDb, 'users')).not.toContain('is_legacy_owner')
  })

  it('subscriptions ya no tiene billing_day', () => {
    testDb = createTestDb()

    expect(columnNames(testDb, 'subscriptions')).not.toContain('billing_day')
  })
})
