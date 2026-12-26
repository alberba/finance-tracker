import { lift } from '../database'
import { users } from '../schema'
import type { Db } from './shared'

/** Fails when the database cannot be read. It reads a table: `SELECT 1` never touches the file. */
async function assertReadableSql(db: Db): Promise<void> {
  await db.select({ id: users.id }).from(users).limit(1)
}

export const assertReadable = lift(assertReadableSql)
