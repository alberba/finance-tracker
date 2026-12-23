/**
 * Exchange rates by currency and day (#504), in euros per unit. Shared
 * reference data like the instrument catalog: no `userId`.
 */

import { and, desc, eq, inArray, lte } from 'drizzle-orm'
import { lift } from '../database'
import { exchangeRates } from '../schema'
import { chunkIds, nowIso, type Db } from './shared'

export type ExchangeRateRow = typeof exchangeRates.$inferSelect
export type SaveExchangeRateInput = Omit<ExchangeRateRow, 'updatedAt'>

async function listFinalSql(db: Db, currency: string, days: string[]): Promise<ExchangeRateRow[]> {
  const rows: ExchangeRateRow[] = []
  for (const chunk of chunkIds(days, 40)) {
    rows.push(
      ...(await db
        .select()
        .from(exchangeRates)
        .where(
          and(
            eq(exchangeRates.currency, currency),
            eq(exchangeRates.final, true),
            inArray(exchangeRates.day, chunk),
          ),
        )),
    )
  }
  return rows
}

/** The newest rate known up to a day, final or not. */
async function getLatestSql(
  db: Db,
  currency: string,
  upTo: string,
): Promise<ExchangeRateRow | undefined> {
  const [row] = await db
    .select()
    .from(exchangeRates)
    .where(and(eq(exchangeRates.currency, currency), lte(exchangeRates.day, upTo)))
    .orderBy(desc(exchangeRates.day))
    .limit(1)
  return row
}

/** Saves the rate of a day over the one it had, unless that one was final. */
async function saveSql(db: Db, input: SaveExchangeRateInput): Promise<void> {
  const row = { ...input, updatedAt: nowIso() }
  await db
    .insert(exchangeRates)
    .values(row)
    .onConflictDoUpdate({
      target: [exchangeRates.currency, exchangeRates.day],
      set: row,
      setWhere: eq(exchangeRates.final, false),
    })
}

export const listFinal = lift(listFinalSql)
export const getLatest = lift(getLatestSql)
export const save = lift(saveSql)
