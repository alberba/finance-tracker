/**
 * Shared helpers for the repository layer.
 *
 * Repositories under `src/db/repositories/*` are the *only* code allowed to call Drizzle
 * directly — API routes and maintenance scripts go through these
 * modules, never raw SQL. Every exported method here (and in every sibling
 * repository file) takes `userId` explicitly and scopes every query by it,
 * so cross-tenant access is impossible to forget at a call site even though
 * the schema already enforces it via FK.
 */

import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core'
import * as schema from '../schema'

import type { Db } from '../sqlite'

export { runInTransaction, type Db } from '../sqlite'

/** Current timestamp in the ISO-8601 string format every table's timestamp columns use. */
export function nowIso(): string {
  return new Date().toISOString()
}

/**
 * Maximum number of bound parameters a single statement accepts.
 *
 * FINANCE-TRACKER-7: `GET /api/bootstrap` returned a 500 with
 * `too many SQL variables` because its batch loaders handed every
 * id of the user's dataset to one `inArray(...)`, and SQLite rejects a
 * statement that binds more parameters than this ceiling. The batch loaders
 * are the ones that build those lists, so the fix belongs to this layer:
 * every unbounded `inArray` here must go through {@link chunkIds} instead of
 * passing the whole id list to a single query.
 */
export const MAX_SQL_VARIABLES_PER_STATEMENT = 50

/** Rows per INSERT when many are written at once, far below SQLite's 32,766 bound values. */
export const ROWS_PER_INSERT = 200

/**
 * Splits `ids` into order-preserving chunks of at most `size` entries, so
 * each chunk can be passed to its own `inArray(...)`.
 *
 * Never returns an empty chunk array for non-empty input (that guarantee is
 * what lets callers accumulate rows in a loop without an extra
 * empty-input branch), and returns `[]` for empty input so the caller's own
 * early return stays the only empty-input path.
 */
export function chunkIds(
  ids: readonly string[],
  size: number = MAX_SQL_VARIABLES_PER_STATEMENT,
): string[][] {
  const chunks: string[][] = []
  for (let start = 0; start < ids.length; start += size) {
    chunks.push(ids.slice(start, start + size))
  }
  return chunks
}

/**
 * `WHERE` condition that narrows a user's relation rows to these parents, or
 * `undefined` when there are too many to name in one statement: the caller
 * then reads every relation row of the user in a single query and keeps the
 * wanted ones, instead of paying one round of SQL per 50 parents.
 */
export function parentFilter(column: SQLiteColumn, ids: readonly string[]): SQL | undefined {
  return ids.length > MAX_SQL_VARIABLES_PER_STATEMENT ? undefined : inArray(column, [...ids])
}

/**
 * `WHERE` condition for the optimistic-concurrency guard, or `undefined` when
 * the caller has no version to pin.
 *
 * Every `update`/`remove` in this layer repeats the same ternary; keeping it
 * here means the guard has one definition instead of twenty-six copies.
 */
export function versionGuard(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each table's version column is a different integer column type
  column: any,
  expectedVersion?: number,
) {
  return expectedVersion === undefined ? undefined : eq(column, expectedVersion)
}

/**
 * Identity the client minted for a new entity (ADR 0001), ready to spread into
 * an insert's values.
 *
 * Optional because the two writers differ: the client always sends one for an
 * entity it creates (the identity is its primary key from the first instant),
 * while imported entities may rely on the server-side UUIDv7 default for `id`
 * and take a server-generated id.
 */
export function clientIdentity(id: string | undefined): { id?: string } {
  return id ? { id } : {}
}

/** Converts a boolean domain flag to the `0`/`1` integer flag columns use. */
export function toFlag(value: boolean | undefined, fallback = 0): number {
  if (value === undefined) {
    return fallback
  }
  return value ? 1 : 0
}

/** Converts a `0`/`1` integer flag column back to a boolean. */
export function fromFlag(value: number): boolean {
  return value === 1
}

/**
 * Canonical form for an email before it is stored in or matched against
 * `users.email`.
 *
 * `users.email` is a plain `text ... unique` column, and SQLite compares text
 * case-sensitively, so `Owner@Example.com` and `owner@example.com` are two
 * different rows and two different lookups. Identity providers do not
 * guarantee any particular casing, so normalization at every read and write
 * keeps identity lookup consistent.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * A write that can never succeed as submitted (dangling/foreign reference,
 * entity still in use). `applyOneCommand` turns it into a terminal
 * `rejected` outcome instead of a 500 the client would retry forever.
 */
export class RejectedCommandError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RejectedCommandError'
  }
}

/** The row of a batch that cannot be written, by its position in it. */
export class RejectedRowError extends RejectedCommandError {
  constructor(
    message: string,
    readonly index: number,
  ) {
    super(message)
    this.name = 'RejectedRowError'
  }
}

/**
 * A saving needs two cash accounts, and the destination cannot be the origin.
 * Checks ownership as well, so a guessed id from another tenant is rejected.
 */
export async function assertSavingAccounts(
  db: Db,
  userId: string,
  refs: { accountId?: string | null; destinationAccountId?: string | null },
): Promise<void> {
  const { accountId, destinationAccountId } = refs
  if (accountId && accountId === destinationAccountId) {
    throw new RejectedCommandError('El ahorro necesita una cuenta destino distinta del origen.')
  }
  for (const [id, label] of [
    [accountId, 'origen'],
    [destinationAccountId, 'destino'],
  ] as const) {
    if (!id) continue
    const [account] = await db
      .select({ kind: schema.accounts.kind })
      .from(schema.accounts)
      .where(and(eq(schema.accounts.id, id), eq(schema.accounts.userId, userId)))
    if (!account) {
      throw new RejectedCommandError('La cuenta indicada no existe o no pertenece al usuario.')
    }
    if (account.kind !== 'cash') {
      throw new RejectedCommandError(`La cuenta ${label} de un ahorro debe ser de efectivo.`)
    }
  }
}

/**
 * The destination of an investment movement is one of the user's investment
 * accounts: the account the instrument lands in (ADR 0007, ADR 0011).
 */
export async function assertInvestmentDestination(
  db: Db,
  userId: string,
  destinationAccountId: string,
): Promise<void> {
  const [account] = await db
    .select({ kind: schema.accounts.kind })
    .from(schema.accounts)
    .where(and(eq(schema.accounts.id, destinationAccountId), eq(schema.accounts.userId, userId)))
  if (!account) {
    throw new RejectedCommandError('La cuenta indicada no existe o no pertenece al usuario.')
  }
  if (account.kind !== 'investment') {
    throw new RejectedCommandError(
      'La cuenta destino de una inversión debe ser una cuenta de inversión.',
    )
  }
}

/**
 * The operation's instrument must exist in the catalog, and the user tracks
 * it: a ficha is created when missing, so a movement, rule or pending never
 * points at an instrument the person does not have (#622, #654). Returns the
 * catalog id to store: a client-minted provisional id resolves through the
 * applied tracking-link create that carried it (its identity may have matched
 * an existing catalog row created elsewhere).
 */
export async function assertInstrumentTracked(
  db: Db,
  userId: string,
  instrumentId: string,
): Promise<string> {
  const [catalog] = await db
    .select({ id: schema.marketInstruments.id })
    .from(schema.marketInstruments)
    .where(eq(schema.marketInstruments.id, instrumentId))
  let resolvedId = instrumentId
  if (!catalog) {
    const mapped = await db
      .select({
        instrumentId: sql<string>`json_extract(${schema.syncCommands.result}, '$.entity.instrumentId')`,
      })
      .from(schema.syncCommands)
      .where(
        and(
          eq(schema.syncCommands.userId, userId),
          eq(schema.syncCommands.status, 'applied'),
          sql`json_extract(${schema.syncCommands.payload}, '$.data.instrumentId') = ${instrumentId}`,
        ),
      )
      .limit(1)
    const mappedId = mapped[0]?.instrumentId
    if (!mappedId) throw new RejectedCommandError('Instrumento no encontrado.')
    const [existing] = await db
      .select({ id: schema.marketInstruments.id })
      .from(schema.marketInstruments)
      .where(eq(schema.marketInstruments.id, mappedId))
    if (!existing) throw new RejectedCommandError('Instrumento no encontrado.')
    resolvedId = mappedId
  }
  const [link] = await db
    .select({ id: schema.userInstruments.id })
    .from(schema.userInstruments)
    .where(
      and(
        eq(schema.userInstruments.userId, userId),
        eq(schema.userInstruments.instrumentId, resolvedId),
      ),
    )
  if (!link) {
    const now = nowIso()
    await db
      .insert(schema.userInstruments)
      .values({ userId, instrumentId: resolvedId, createdAt: now, updatedAt: now })
  }
  return resolvedId
}

/**
 * Cross-tenant FK-ownership guard (security fix).
 *
 * `accountId`/`categoryId` columns on `transactions`, `subscriptions`,
 * `recurring_rules`, `pending_movements`, and `categoryId` on
 * `budget_entries` only reference `accounts.id`/`categories.id` *globally*
 * at the schema level — SQLite's `FOREIGN KEY` constraint just asserts the
 * row exists, not that it belongs to the same `user_id`. Without this
 * check, a `create`/`update` sync command could attach an entity to
 * *another* user's real account/category id (guessed, or replayed from a
 * `sync_changes`/export payload) and it would silently succeed. Every
 * repository write path that accepts an `accountId`/`categoryId` from
 * untrusted (client) input must call this first; bulk-insert paths used
 * only by trusted maintenance scripts are exempt.
 */
export async function assertOwnedReferences(
  db: Db,
  userId: string,
  refs: {
    accountId?: string | null
    categoryId?: string | null
    recurringRuleId?: string | null
    snapshotId?: string | null
    contributionId?: string | null
  },
): Promise<void> {
  if (refs.accountId) {
    const [account] = await db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(and(eq(schema.accounts.id, refs.accountId), eq(schema.accounts.userId, userId)))
    if (!account) {
      throw new RejectedCommandError('La cuenta indicada no existe o no pertenece al usuario.')
    }
  }
  if (refs.categoryId) {
    const [category] = await db
      .select({ id: schema.categories.id })
      .from(schema.categories)
      .where(and(eq(schema.categories.id, refs.categoryId), eq(schema.categories.userId, userId)))
    if (!category) {
      throw new RejectedCommandError('La categoría indicada no existe o no pertenece al usuario.')
    }
  }
  if (refs.recurringRuleId) {
    const [rule] = await db
      .select({ id: schema.recurringRules.id })
      .from(schema.recurringRules)
      .where(
        and(
          eq(schema.recurringRules.id, refs.recurringRuleId),
          eq(schema.recurringRules.userId, userId),
        ),
      )
    if (!rule) {
      throw new RejectedCommandError(
        'La regla recurrente indicada no existe o no pertenece al usuario.',
      )
    }
  }
  if (refs.snapshotId) {
    const [snapshot] = await db
      .select({ id: schema.wealthSnapshots.id })
      .from(schema.wealthSnapshots)
      .where(
        and(
          eq(schema.wealthSnapshots.id, refs.snapshotId),
          eq(schema.wealthSnapshots.userId, userId),
        ),
      )
    if (!snapshot) {
      throw new RejectedCommandError('La instantánea indicada no existe o no pertenece al usuario.')
    }
  }
  if (refs.contributionId) {
    const [contribution] = await db
      .select({ id: schema.contributions.id })
      .from(schema.contributions)
      .where(
        and(
          eq(schema.contributions.id, refs.contributionId),
          eq(schema.contributions.userId, userId),
        ),
      )
    if (!contribution) {
      throw new RejectedCommandError('La aportación indicada no existe o no pertenece al usuario.')
    }
  }
}
