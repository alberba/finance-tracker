/**
 * Accounts, categories and TWR liquidity-account repository (WP6).
 *
 * Money conversion happens at this boundary (per WP2/WP6): callers pass and
 * receive plain decimal `openingBalance` floats, never the stored
 * `opening_balance_minor` integer directly.
 */

import { and, eq, inArray } from 'drizzle-orm'
import { lift } from '../database'
import { fromMinorUnits, toMinorUnits } from '../../lib/money'
import {
  accounts,
  bitvavoConnections,
  budgetEntries,
  categories,
  contributionAllocations,
  goals,
  pendingMovements,
  recurringRules,
  snapshotBalances,
  stockeventsSymbolMappings,
  subscriptions,
  transactions,
  twrLiquidityAccounts,
  userInstruments,
} from '../schema'
import {
  type Db,
  RejectedCommandError,
  assertOwnedReferences,
  chunkIds,
  clientIdentity,
  fromFlag,
  nowIso,
  toFlag,
  versionGuard,
} from './shared'

/**
 * No FK in the v2 DDL cascades and D1 always enforces them, so deleting a
 * still-referenced account/category would fail with a raw constraint error.
 * Rejecting it up front keeps the sync queue moving (audit §2.6).
 */
async function isReferenced(
  db: Db,
  userId: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- any table with `userId` + the referencing column
  refs: Array<{ table: any; column: any }>,
  id: string,
): Promise<boolean> {
  for (const { table, column } of refs) {
    // Some referencing tables (e.g. bitvavo_connections) use `user_id` as
    // their primary key and have no `id` column, so select `user_id`: every
    // table accepted here carries it.
    const [row] = await db
      .select({ userId: table.userId })
      .from(table)
      .where(and(eq(column, id), eq(table.userId, userId)))
      .limit(1)
    if (row) return true
  }
  return false
}

export type AccountRow = Omit<
  typeof accounts.$inferSelect,
  'openingBalanceMinor' | 'isArchived'
> & {
  openingBalance: number
  isArchived: boolean
}
export type CategoryRow = typeof categories.$inferSelect
export type TwrLiquidityAccountRow = typeof twrLiquidityAccounts.$inferSelect

export interface CreateAccountInput {
  /** Identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  legacyId?: string | null
  name: string
  kind: string
  currency: string
  openingBalance: number
  isArchived?: boolean
}

export interface UpdateAccountInput {
  name?: string
  kind?: string
  currency?: string
  openingBalance?: number
  isArchived?: boolean
}

function toAccountRow(row: typeof accounts.$inferSelect): AccountRow {
  return {
    ...row,
    openingBalance: fromMinorUnits(row.openingBalanceMinor, row.currency),
    isArchived: fromFlag(row.isArchived),
  }
}

// -- accounts ----------------------------------------------------------------

async function listByUserSql(db: Db, userId: string): Promise<AccountRow[]> {
  const rows = await db.select().from(accounts).where(eq(accounts.userId, userId))
  return rows.map(toAccountRow)
}

async function getSql(db: Db, userId: string, id: string): Promise<AccountRow | undefined> {
  const [row] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.id, id), eq(accounts.userId, userId)))
  return row ? toAccountRow(row) : undefined
}

async function createSql(db: Db, userId: string, input: CreateAccountInput): Promise<AccountRow> {
  const now = nowIso()
  const [row] = await db
    .insert(accounts)
    .values({
      ...clientIdentity(input.id),
      userId,
      legacyId: input.legacyId ?? null,
      name: input.name,
      kind: input.kind,
      currency: input.currency,
      openingBalanceMinor: toMinorUnits(input.openingBalance, input.currency),
      isArchived: toFlag(input.isArchived),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return toAccountRow(row)
}

async function updateSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateAccountInput,
  expectedVersion?: number,
): Promise<AccountRow | undefined> {
  const existing = await getSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  const nextCurrency = input.currency ?? existing.currency
  const nextOpeningBalance = input.openingBalance ?? existing.openingBalance
  const [row] = await db
    .update(accounts)
    .set({
      name: input.name ?? existing.name,
      kind: input.kind ?? existing.kind,
      currency: nextCurrency,
      openingBalanceMinor: toMinorUnits(nextOpeningBalance, nextCurrency),
      isArchived: toFlag(input.isArchived, existing.isArchived ? 1 : 0),
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(accounts.id, id),
        eq(accounts.userId, userId),
        versionGuard(accounts.version, expectedVersion),
      ),
    )
    .returning()
  return row ? toAccountRow(row) : undefined
}

async function removeSql(
  db: Db,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<boolean> {
  const existing = await getSql(db, userId, id)
  if (!existing) {
    return false
  }
  const inUse = await isReferenced(
    db,
    userId,
    [
      { table: transactions, column: transactions.accountId },
      { table: transactions, column: transactions.destinationAccountId },
      { table: pendingMovements, column: pendingMovements.accountId },
      { table: pendingMovements, column: pendingMovements.destinationAccountId },
      { table: recurringRules, column: recurringRules.accountId },
      { table: recurringRules, column: recurringRules.destinationAccountId },
      { table: subscriptions, column: subscriptions.accountId },
      { table: twrLiquidityAccounts, column: twrLiquidityAccounts.accountId },
      { table: contributionAllocations, column: contributionAllocations.accountId },
      { table: snapshotBalances, column: snapshotBalances.accountId },
      { table: bitvavoConnections, column: bitvavoConnections.accountId },
    ],
    id,
  )
  if (inUse) {
    throw new RejectedCommandError(
      'La cuenta tiene movimientos u otros datos asociados y no se puede eliminar.',
    )
  }
  const deleted = await db
    .delete(accounts)
    .where(
      and(
        eq(accounts.id, id),
        eq(accounts.userId, userId),
        versionGuard(accounts.version, expectedVersion),
      ),
    )
    .returning({ id: accounts.id })
  return deleted.length > 0
}

async function bulkInsertSql(
  db: Db,
  userId: string,
  inputs: CreateAccountInput[],
): Promise<AccountRow[]> {
  if (inputs.length === 0) {
    return []
  }
  const now = nowIso()
  const rows = await db
    .insert(accounts)
    .values(
      inputs.map((input) => ({
        ...clientIdentity(input.id),
        userId,
        legacyId: input.legacyId ?? null,
        name: input.name,
        kind: input.kind,
        currency: input.currency,
        openingBalanceMinor: toMinorUnits(input.openingBalance, input.currency),
        isArchived: toFlag(input.isArchived),
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning()
  return rows.map(toAccountRow)
}

// -- categories ---------------------------------------------------------------

export interface CreateCategoryInput {
  /** Identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  legacyId?: string | null
  name: string
  kind: string
  sortOrder?: number
  emoji?: string | null
}

export interface UpdateCategoryInput {
  name?: string
  kind?: string
  sortOrder?: number
  emoji?: string | null
}

async function listCategoriesByUserSql(db: Db, userId: string): Promise<CategoryRow[]> {
  return db.select().from(categories).where(eq(categories.userId, userId))
}

async function getCategorySql(
  db: Db,
  userId: string,
  id: string,
): Promise<CategoryRow | undefined> {
  const [row] = await db
    .select()
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
  return row
}

async function createCategorySql(
  db: Db,
  userId: string,
  input: CreateCategoryInput,
): Promise<CategoryRow> {
  const now = nowIso()
  const [row] = await db
    .insert(categories)
    .values({
      ...clientIdentity(input.id),
      userId,
      legacyId: input.legacyId ?? null,
      name: input.name,
      kind: input.kind,
      sortOrder: input.sortOrder ?? 0,
      emoji: input.emoji ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function updateCategorySql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateCategoryInput,
  expectedVersion?: number,
): Promise<CategoryRow | undefined> {
  const existing = await getCategorySql(db, userId, id)
  if (!existing) {
    return undefined
  }
  const [row] = await db
    .update(categories)
    .set({
      name: input.name ?? existing.name,
      kind: input.kind ?? existing.kind,
      sortOrder: input.sortOrder ?? existing.sortOrder,
      emoji: input.emoji === undefined ? existing.emoji : input.emoji,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(categories.id, id),
        eq(categories.userId, userId),
        versionGuard(categories.version, expectedVersion),
      ),
    )
    .returning()
  return row
}

async function removeCategorySql(
  db: Db,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<boolean> {
  const existing = await getCategorySql(db, userId, id)
  if (!existing) {
    return false
  }
  const inUse = await isReferenced(
    db,
    userId,
    [
      { table: transactions, column: transactions.categoryId },
      { table: pendingMovements, column: pendingMovements.categoryId },
      { table: recurringRules, column: recurringRules.categoryId },
      { table: subscriptions, column: subscriptions.categoryId },
      { table: budgetEntries, column: budgetEntries.categoryId },
      { table: goals, column: goals.categoryId },
      { table: userInstruments, column: userInstruments.categoryId },
      { table: stockeventsSymbolMappings, column: stockeventsSymbolMappings.categoryId },
    ],
    id,
  )
  if (inUse) {
    throw new RejectedCommandError('La categoría está en uso y no se puede eliminar.')
  }
  const deleted = await db
    .delete(categories)
    .where(
      and(
        eq(categories.id, id),
        eq(categories.userId, userId),
        versionGuard(categories.version, expectedVersion),
      ),
    )
    .returning({ id: categories.id })
  return deleted.length > 0
}

async function bulkInsertCategoriesSql(
  db: Db,
  userId: string,
  inputs: CreateCategoryInput[],
): Promise<CategoryRow[]> {
  if (inputs.length === 0) {
    return []
  }
  const now = nowIso()
  return db
    .insert(categories)
    .values(
      inputs.map((input) => ({
        ...clientIdentity(input.id),
        userId,
        legacyId: input.legacyId ?? null,
        name: input.name,
        kind: input.kind,
        sortOrder: input.sortOrder ?? 0,
        emoji: input.emoji ?? null,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning()
}

// -- twr_liquidity_accounts -----------------------------------------------------

export interface CreateTwrLiquidityAccountInput {
  legacyId?: string | null
  accountId: string
  name: string
}

async function listTwrLiquidityAccountsByUserSql(
  db: Db,
  userId: string,
): Promise<TwrLiquidityAccountRow[]> {
  return db.select().from(twrLiquidityAccounts).where(eq(twrLiquidityAccounts.userId, userId))
}

async function getTwrLiquidityAccountSql(
  db: Db,
  userId: string,
  id: string,
): Promise<TwrLiquidityAccountRow | undefined> {
  const [row] = await db
    .select()
    .from(twrLiquidityAccounts)
    .where(and(eq(twrLiquidityAccounts.id, id), eq(twrLiquidityAccounts.userId, userId)))
  return row
}

async function createTwrLiquidityAccountSql(
  db: Db,
  userId: string,
  input: CreateTwrLiquidityAccountInput,
): Promise<TwrLiquidityAccountRow> {
  await assertOwnedReferences(db, userId, { accountId: input.accountId })
  const now = nowIso()
  const [row] = await db
    .insert(twrLiquidityAccounts)
    .values({
      userId,
      legacyId: input.legacyId ?? null,
      accountId: input.accountId,
      name: input.name,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function removeTwrLiquidityAccountSql(db: Db, userId: string, id: string): Promise<boolean> {
  const existing = await getTwrLiquidityAccountSql(db, userId, id)
  if (!existing) {
    return false
  }
  await db
    .delete(twrLiquidityAccounts)
    .where(and(eq(twrLiquidityAccounts.id, id), eq(twrLiquidityAccounts.userId, userId)))
  return true
}

async function bulkInsertTwrLiquidityAccountsSql(
  db: Db,
  userId: string,
  inputs: CreateTwrLiquidityAccountInput[],
): Promise<TwrLiquidityAccountRow[]> {
  if (inputs.length === 0) {
    return []
  }
  for (const input of inputs) {
    await assertOwnedReferences(db, userId, { accountId: input.accountId })
  }
  const now = nowIso()
  return db
    .insert(twrLiquidityAccounts)
    .values(
      inputs.map((input) => ({
        userId,
        legacyId: input.legacyId ?? null,
        accountId: input.accountId,
        name: input.name,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning()
}

/**
 * Replaces the user's whole TWR liquidity selection with `accountIds` — the
 * selection is a set the user toggles, so it is written as one unit.
 */
async function replaceTwrLiquidityAccountsSql(
  db: Db,
  userId: string,
  accountIds: string[],
): Promise<TwrLiquidityAccountRow[]> {
  await db.delete(twrLiquidityAccounts).where(eq(twrLiquidityAccounts.userId, userId))
  const ids = [...new Set(accountIds)]
  if (ids.length === 0) {
    return []
  }
  const ownedAccounts: (typeof accounts.$inferSelect)[] = []
  for (const chunk of chunkIds(ids)) {
    ownedAccounts.push(
      ...(await db
        .select()
        .from(accounts)
        .where(and(eq(accounts.userId, userId), inArray(accounts.id, chunk)))),
    )
  }
  const byId = new Map(ownedAccounts.map((account) => [account.id, account]))
  return bulkInsertTwrLiquidityAccountsSql(
    db,
    userId,
    ids.map((accountId) => {
      const account = byId.get(accountId)
      if (!account) {
        throw new RejectedCommandError('La cuenta indicada no existe o no pertenece al usuario.')
      }
      return { accountId, name: account.name }
    }),
  )
}

export const listByUser = lift(listByUserSql)
export const get = lift(getSql)
export const create = lift(createSql)
export const update = lift(updateSql)
export const remove = lift(removeSql)
export const bulkInsert = lift(bulkInsertSql)
export const listCategoriesByUser = lift(listCategoriesByUserSql)
export const getCategory = lift(getCategorySql)
export const createCategory = lift(createCategorySql)
export const updateCategory = lift(updateCategorySql)
export const removeCategory = lift(removeCategorySql)
export const bulkInsertCategories = lift(bulkInsertCategoriesSql)
export const listTwrLiquidityAccountsByUser = lift(listTwrLiquidityAccountsByUserSql)
export const getTwrLiquidityAccount = lift(getTwrLiquidityAccountSql)
export const createTwrLiquidityAccount = lift(createTwrLiquidityAccountSql)
export const removeTwrLiquidityAccount = lift(removeTwrLiquidityAccountSql)
export const bulkInsertTwrLiquidityAccounts = lift(bulkInsertTwrLiquidityAccountsSql)
export const replaceTwrLiquidityAccounts = lift(replaceTwrLiquidityAccountsSql)
