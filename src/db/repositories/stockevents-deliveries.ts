/**
 * `stockevents_deliveries` repository: what is sent to Stock Events, once per movement.
 *
 * `claimNext` is the only way to start sending a queued row, and reserves it until `leaseUntil`; `settle` and
 * `discard` only touch the attempt they were given, so one that took too long and was taken over
 * by another process changes nothing.
 */

import { and, asc, eq, exists, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm'
import { lift } from '../database'
import { stockeventsDeliveries as deliveries, transactions } from '../schema'
import { nowIso, type Db } from './shared'

export type StockeventsDeliveryRow = typeof deliveries.$inferSelect
export type DeliveryError = NonNullable<StockeventsDeliveryRow['lastError']>

export interface ReserveDeliveryInput {
  transactionId: string
  occurrenceId: string | null
  executedAt: string | null
  toCash: boolean | null
  /** `sending` when the caller sends it right away. */
  status: 'pending' | 'sending'
  nextAttemptAt: number
  grossMinor?: number
  grossCurrency?: string
}

/** Undefined when its movement, or its occurrence, already has one. */
async function reserveSql(
  db: Db,
  userId: string,
  input: ReserveDeliveryInput,
): Promise<StockeventsDeliveryRow | undefined> {
  const now = nowIso()
  const [row] = await db
    .insert(deliveries)
    .values({
      ...input,
      userId,
      idempotencyKey: `finance-tracker-${input.transactionId}`,
      attempts: input.status === 'sending' ? 1 : 0,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning()
  return row
}

async function findSql(
  db: Db,
  userId: string,
  transactionId: string,
): Promise<StockeventsDeliveryRow | undefined> {
  const [row] = await db
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.userId, userId), eq(deliveries.transactionId, transactionId)))
  return row
}

async function findByOccurrenceSql(
  db: Db,
  userId: string,
  occurrenceId: string,
): Promise<StockeventsDeliveryRow | undefined> {
  const [row] = await db
    .select()
    .from(deliveries)
    .where(and(eq(deliveries.userId, userId), eq(deliveries.occurrenceId, occurrenceId)))
  return row
}

async function setOccurrenceSql(
  db: Db,
  userId: string,
  transactionId: string,
  occurrenceId: string,
): Promise<void> {
  await db
    .update(deliveries)
    .set({ occurrenceId, updatedAt: nowIso() })
    .where(and(eq(deliveries.userId, userId), eq(deliveries.transactionId, transactionId)))
}

/** The occurrence ended up in another movement than the one it was sent for. */
async function relinkOccurrenceSql(
  db: Db,
  userId: string,
  occurrenceId: string,
  transactionId: string,
): Promise<void> {
  await db
    .update(deliveries)
    .set({ transactionId, updatedAt: nowIso() })
    .where(and(eq(deliveries.userId, userId), eq(deliveries.occurrenceId, occurrenceId)))
}

async function relinkSql(db: Db, userId: string, id: string, transactionId: string): Promise<void> {
  await db
    .update(deliveries)
    .set({ transactionId, updatedAt: nowIso() })
    .where(and(eq(deliveries.userId, userId), eq(deliveries.id, id)))
}

async function setGrossSql(db: Db, userId: string, id: string, grossMinor: number): Promise<void> {
  await db
    .update(deliveries)
    .set({ grossMinor, updatedAt: nowIso() })
    .where(and(eq(deliveries.userId, userId), eq(deliveries.id, id)))
}

async function removeSql(db: Db, userId: string, id: string): Promise<void> {
  await db.delete(deliveries).where(and(eq(deliveries.userId, userId), eq(deliveries.id, id)))
}

const due = (now: number) =>
  and(inArray(deliveries.status, ['pending', 'sending']), lte(deliveries.nextAttemptAt, now))

async function listUsersWithDueSql(db: Db, now: number): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: deliveries.userId })
    .from(deliveries)
    .where(due(now))
  return rows.map(({ userId }) => userId)
}

async function claimNextSql(
  db: Db,
  userId: string,
  now: number,
  leaseUntil: number,
): Promise<StockeventsDeliveryRow | undefined> {
  const next = db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(and(eq(deliveries.userId, userId), due(now)))
    .orderBy(asc(deliveries.nextAttemptAt), asc(deliveries.id))
    .limit(1)
  const [row] = await db
    .update(deliveries)
    .set({
      status: 'sending',
      attempts: sql`${deliveries.attempts} + 1`,
      nextAttemptAt: leaseUntil,
      updatedAt: nowIso(),
    })
    .where(inArray(deliveries.id, next))
    .returning()
  return row
}

const sameAttempt = (row: StockeventsDeliveryRow) =>
  and(
    eq(deliveries.userId, row.userId),
    eq(deliveries.id, row.id),
    eq(deliveries.status, 'sending'),
    eq(deliveries.attempts, row.attempts),
  )

async function settleSql(
  db: Db,
  row: StockeventsDeliveryRow,
  outcome: {
    status: 'sent' | 'pending' | 'failed'
    lastError: DeliveryError | null
    lastStatus: number | null
    nextAttemptAt?: number
    grossMinor?: number
    grossCurrency?: string
  },
): Promise<void> {
  await db
    .update(deliveries)
    .set({ ...outcome, updatedAt: nowIso() })
    .where(sameAttempt(row))
}

async function discardSql(db: Db, row: StockeventsDeliveryRow): Promise<void> {
  await db.delete(deliveries).where(sameAttempt(row))
}

/** Stock Events refused the key: nothing else is tried until it changes or the person asks. */
async function isKeyRejectedSql(db: Db, userId: string): Promise<boolean> {
  const rows = await db
    .select({ id: deliveries.id })
    .from(deliveries)
    .where(
      and(
        eq(deliveries.userId, userId),
        eq(deliveries.status, 'failed'),
        eq(deliveries.lastError, 'key-rejected'),
      ),
    )
    .limit(1)
  return rows.length > 0
}

/** Those not sent yet whose movement is here. */
async function listUnsentSql(db: Db, userId: string): Promise<StockeventsDeliveryRow[]> {
  return db
    .select()
    .from(deliveries)
    .where(
      and(
        eq(deliveries.userId, userId),
        ne(deliveries.status, 'sent'),
        exists(
          db
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(eq(transactions.id, deliveries.transactionId), eq(transactions.userId, userId)),
            ),
        ),
      ),
    )
}

/** Starts again with those that did not get there; one being sent right now is left alone. */
async function retrySql(
  db: Db,
  userId: string,
  now: number,
  lastError?: DeliveryError,
): Promise<void> {
  await db
    .update(deliveries)
    .set({ status: 'pending', attempts: 0, nextAttemptAt: now, updatedAt: nowIso() })
    .where(
      and(
        eq(deliveries.userId, userId),
        inArray(deliveries.status, ['pending', 'failed']),
        lastError ? eq(deliveries.lastError, lastError) : isNotNull(deliveries.lastError),
      ),
    )
}

export const reserve = lift(reserveSql)
export const find = lift(findSql)
export const findByOccurrence = lift(findByOccurrenceSql)
export const setOccurrence = lift(setOccurrenceSql)
export const relink = lift(relinkSql)
export const relinkOccurrence = lift(relinkOccurrenceSql)
export const setGross = lift(setGrossSql)
export const remove = lift(removeSql)
export const listUsersWithDue = lift(listUsersWithDueSql)
export const claimNext = lift(claimNextSql)
export const settle = lift(settleSql)
export const discard = lift(discardSql)
export const isKeyRejected = lift(isKeyRejectedSql)
export const listUnsent = lift(listUnsentSql)
export const retry = lift(retrySql)
