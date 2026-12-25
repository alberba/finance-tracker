/** Identity and version of a user's rows in any table that has both, for restoring a backup over them. */

import { eq } from 'drizzle-orm'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import { lift } from '../database'
import type { Db } from './shared'

export type VersionedTable = SQLiteTable & {
  id: SQLiteColumn
  userId: SQLiteColumn
  version: SQLiteColumn
}

async function listIdentitiesSql(
  db: Db,
  userId: string,
  table: VersionedTable,
): Promise<{ id: string; version: number }[]> {
  const rows = await db
    .select({ id: table.id, version: table.version })
    .from(table)
    .where(eq(table.userId, userId))
  return rows as { id: string; version: number }[]
}

/** Leaves every row the user has in the table at this version. */
async function setVersionSql(
  db: Db,
  userId: string,
  table: VersionedTable,
  version: number,
): Promise<void> {
  await db.update(table).set({ version }).where(eq(table.userId, userId))
}

export const listIdentities = lift(listIdentitiesSql)
export const setVersion = lift(setVersionSql)
