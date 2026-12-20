/** `pending_movements` repository — generated, not-yet-confirmed recurring occurrences. */

import { and, eq } from 'drizzle-orm'
import { lift } from '../database'
import { carriesDestination, isTrade, isTransfer } from '../../domain/transactions/movement-types'
import {
  fromMinorUnits,
  fromUnitPriceDecimal,
  toMinorUnits,
  toUnitPriceDecimal,
} from '../../lib/money'
import { pendingMovements } from '../schema'
import {
  type Db,
  RejectedCommandError,
  assertOwnedReferences,
  assertInstrumentTracked,
  assertInvestmentDestination,
  assertSavingAccounts,
  clientIdentity,
  nowIso,
  versionGuard,
} from './shared'

export type PendingMovementRow = Omit<
  typeof pendingMovements.$inferSelect,
  'amountMinor' | 'unitPrice' | 'feeMinor' | 'units'
> & {
  amount: number
  /** Operation fields — present only on an investment occurrence. */
  units: number | null
  unitPrice: number | null
  fee: number | null
}

export interface CreatePendingMovementInput {
  /** Identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  recurringRuleId: string
  accountId?: string | null
  destinationAccountId?: string | null
  categoryId?: string | null
  amount: number
  currency: string
  dueDate: string
  accountingMonth?: number | null
  type?: string | null
  description?: string | null
  instrumentId?: string | null
  side?: string | null
  units?: number | null
  unitPrice?: number | null
  fee?: number | null
  time?: string | null
  transactionId?: string | null
  status?: string
}

export interface UpdatePendingMovementInput {
  accountId?: string | null
  destinationAccountId?: string | null
  categoryId?: string | null
  amount?: number
  currency?: string
  dueDate?: string
  accountingMonth?: number | null
  type?: string | null
  description?: string | null
  instrumentId?: string | null
  side?: string | null
  units?: number | null
  unitPrice?: number | null
  fee?: number | null
  time?: string | null
  transactionId?: string | null
  status?: string
}

function toRow(row: typeof pendingMovements.$inferSelect): PendingMovementRow {
  const { amountMinor, unitPrice, feeMinor, units, ...rest } = row
  return {
    ...rest,
    amount: fromMinorUnits(amountMinor, row.currency),
    units: units === null ? null : Number(units),
    unitPrice: unitPrice === null ? null : fromUnitPriceDecimal(unitPrice),
    fee: feeMinor === null ? null : fromMinorUnits(feeMinor, row.currency),
  }
}

/** The movement-template columns beyond amount/date, in write shape. */
function templateValues(
  input: {
    type?: string | null
    description?: string | null
    instrumentId?: string | null
    side?: string | null
    units?: number | null
    unitPrice?: number | null
    fee?: number | null
    time?: string | null
    transactionId?: string | null
  },
  currency: string,
) {
  const trade = isTrade(input.type)
  return {
    type: input.type ?? null,
    description: input.description ?? null,
    instrumentId: trade ? (input.instrumentId ?? null) : null,
    side: trade ? (input.side ?? null) : null,
    units: !trade || input.units === null || input.units === undefined ? null : String(input.units),
    unitPrice:
      !trade || input.unitPrice === null || input.unitPrice === undefined
        ? null
        : toUnitPriceDecimal(input.unitPrice),
    feeMinor:
      !trade || input.fee === null || input.fee === undefined
        ? null
        : toMinorUnits(input.fee, currency),
    time: input.time ?? null,
    transactionId: input.transactionId ?? null,
  }
}

async function listByUserSql(db: Db, userId: string): Promise<PendingMovementRow[]> {
  const rows = await db.select().from(pendingMovements).where(eq(pendingMovements.userId, userId))
  return rows.map(toRow)
}

async function getSql(db: Db, userId: string, id: string): Promise<PendingMovementRow | undefined> {
  const [row] = await db
    .select()
    .from(pendingMovements)
    .where(and(eq(pendingMovements.id, id), eq(pendingMovements.userId, userId)))
  return row ? toRow(row) : undefined
}

async function createSql(
  db: Db,
  userId: string,
  input: CreatePendingMovementInput,
): Promise<PendingMovementRow> {
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
    recurringRuleId: input.recurringRuleId,
  })
  const destinationAccountId = carriesDestination(input.type)
    ? (input.destinationAccountId ?? null)
    : null
  let instrumentId: string | null = null
  if (isTransfer(input.type)) {
    if (!destinationAccountId) {
      throw new RejectedCommandError('El ahorro necesita una cuenta destino.')
    }
    await assertSavingAccounts(db, userId, { accountId: input.accountId, destinationAccountId })
  } else if (isTrade(input.type)) {
    if (!destinationAccountId) {
      throw new RejectedCommandError('La inversión necesita una cuenta destino.')
    }
    await assertInvestmentDestination(db, userId, destinationAccountId)
    if (!input.instrumentId) {
      throw new RejectedCommandError('La inversión necesita su operación e instrumento.')
    }
    instrumentId = await assertInstrumentTracked(db, userId, input.instrumentId)
  }
  const now = nowIso()
  const [row] = await db
    .insert(pendingMovements)
    .values({
      ...clientIdentity(input.id),
      userId,
      recurringRuleId: input.recurringRuleId,
      accountId: input.accountId ?? null,
      destinationAccountId,
      categoryId: input.categoryId ?? null,
      amountMinor: toMinorUnits(input.amount, input.currency),
      currency: input.currency,
      dueDate: input.dueDate,
      accountingMonth: input.accountingMonth ?? null,
      ...templateValues({ ...input, instrumentId }, input.currency),
      status: input.status ?? 'pending',
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return toRow(row)
}

async function updateSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdatePendingMovementInput,
  expectedVersion?: number,
): Promise<PendingMovementRow | undefined> {
  const existing = await getSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
  })
  const nextCurrency = input.currency ?? existing.currency
  const nextAmount = input.amount ?? existing.amount
  const nextType = input.type === undefined ? existing.type : input.type
  const nextAccountId = input.accountId === undefined ? existing.accountId : input.accountId
  const nextDestination = !carriesDestination(nextType)
    ? null
    : input.destinationAccountId === undefined
      ? nextType === existing.type
        ? existing.destinationAccountId
        : null
      : input.destinationAccountId
  let nextInstrumentId: string | null = null
  if (isTransfer(nextType)) {
    if (!nextDestination) {
      throw new RejectedCommandError('El ahorro necesita una cuenta destino.')
    }
    await assertSavingAccounts(db, userId, {
      accountId: nextAccountId,
      destinationAccountId: nextDestination,
    })
  } else if (isTrade(nextType)) {
    if (!nextDestination) {
      throw new RejectedCommandError('La inversión necesita una cuenta destino.')
    }
    if (nextDestination !== existing.destinationAccountId) {
      await assertInvestmentDestination(db, userId, nextDestination)
    }
    const targetInstrumentId =
      input.instrumentId === undefined
        ? existing.type === nextType
          ? existing.instrumentId
          : null
        : input.instrumentId
    if (!targetInstrumentId) {
      throw new RejectedCommandError('La inversión necesita su operación e instrumento.')
    }
    nextInstrumentId = await assertInstrumentTracked(db, userId, targetInstrumentId)
  }
  const [row] = await db
    .update(pendingMovements)
    .set({
      accountId: nextAccountId,
      destinationAccountId: nextDestination,
      categoryId: input.categoryId === undefined ? existing.categoryId : input.categoryId,
      amountMinor: toMinorUnits(nextAmount, nextCurrency),
      currency: nextCurrency,
      dueDate: input.dueDate ?? existing.dueDate,
      accountingMonth:
        input.accountingMonth === undefined ? existing.accountingMonth : input.accountingMonth,
      ...templateValues(
        {
          type: nextType,
          description: input.description === undefined ? existing.description : input.description,
          instrumentId: nextInstrumentId,
          side: input.side === undefined ? existing.side : input.side,
          units: input.units === undefined ? existing.units : input.units,
          unitPrice: input.unitPrice === undefined ? existing.unitPrice : input.unitPrice,
          fee: input.fee === undefined ? existing.fee : input.fee,
          time: input.time === undefined ? existing.time : input.time,
          transactionId:
            input.transactionId === undefined ? existing.transactionId : input.transactionId,
        },
        nextCurrency,
      ),
      status: input.status ?? existing.status,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(pendingMovements.id, id),
        eq(pendingMovements.userId, userId),
        versionGuard(pendingMovements.version, expectedVersion),
      ),
    )
    .returning()
  return row ? toRow(row) : undefined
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
  const deleted = await db
    .delete(pendingMovements)
    .where(
      and(
        eq(pendingMovements.id, id),
        eq(pendingMovements.userId, userId),
        versionGuard(pendingMovements.version, expectedVersion),
      ),
    )
    .returning({ id: pendingMovements.id })
  return deleted.length > 0
}

async function bulkInsertSql(
  db: Db,
  userId: string,
  inputs: CreatePendingMovementInput[],
): Promise<PendingMovementRow[]> {
  if (inputs.length === 0) {
    return []
  }
  const now = nowIso()
  const rows = await db
    .insert(pendingMovements)
    .values(
      inputs.map((input) => ({
        ...clientIdentity(input.id),
        userId,
        recurringRuleId: input.recurringRuleId,
        accountId: input.accountId ?? null,
        categoryId: input.categoryId ?? null,
        amountMinor: toMinorUnits(input.amount, input.currency),
        currency: input.currency,
        dueDate: input.dueDate,
        accountingMonth: input.accountingMonth ?? null,
        ...templateValues(input, input.currency),
        status: input.status ?? 'pending',
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning()
  return rows.map(toRow)
}

export const listByUser = lift(listByUserSql)
export const get = lift(getSql)
export const create = lift(createSql)
export const update = lift(updateSql)
export const remove = lift(removeSql)
export const bulkInsert = lift(bulkInsertSql)
