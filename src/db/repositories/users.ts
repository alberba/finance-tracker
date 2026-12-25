/**
 * Users repository.
 *
 * `users.id` IS the tenant identity that every other table's `user_id` FKs
 * to (see `src/db/schema/users.ts`), so unlike every other repository in
 * this directory there is no *other* user to scope `users` rows by. Identity
 * provisioning lives in the authentication boundary.
 */

import { eq } from 'drizzle-orm'
import { lift } from '../database'
import { issueReports, users } from '../schema'
import { normalizeEmail, nowIso, type Db } from './shared'

export type UserRow = typeof users.$inferSelect

export interface CreateUserInput {
  email: string
  displayName?: string | null
}

async function getSql(db: Db, id: string): Promise<UserRow | undefined> {
  const [row] = await db.select().from(users).where(eq(users.id, id))
  return row
}

async function getByEmailSql(db: Db, email: string): Promise<UserRow | undefined> {
  const [row] = await db
    .select()
    .from(users)
    .where(eq(users.email, normalizeEmail(email)))
  return row
}

async function createSql(db: Db, input: CreateUserInput): Promise<UserRow> {
  const now = nowIso()
  const [row] = await db
    .insert(users)
    .values({
      email: normalizeEmail(input.email),
      displayName: input.displayName ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function removeSql(db: Db, id: string): Promise<boolean> {
  const existing = await getSql(db, id)
  if (!existing) {
    return false
  }
  // `issue_reports` referencia `users` sin cascada: se borra antes para que la
  // baja de la cuenta no falle por la FK ni deje filas huérfanas ([D10]).
  await db.delete(issueReports).where(eq(issueReports.userId, id))
  await db.delete(users).where(eq(users.id, id))
  return true
}
export const getByEmail = lift(getByEmailSql)
export const create = lift(createSql)
export const remove = lift(removeSql)
