/** `recurring_rules` repository. */

import { and, eq, ne } from 'drizzle-orm'
import { lift } from '../database'
import { carriesDestination, isTrade, isTransfer } from '../../domain/transactions/movement-types'
import {
  fromMinorUnits,
  fromUnitPriceDecimal,
  toMinorUnits,
  toUnitPriceDecimal,
} from '../../lib/money'
import { pendingMovements, recurringRules } from '../schema'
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

export type RecurringRuleRow = Omit<
  typeof recurringRules.$inferSelect,
  'amountMinor' | 'unitPrice' | 'feeMinor' | 'units'
> & {
  amount: number
  /** Operation fields — present only on an investment rule. */
  units: number | null
  unitPrice: number | null
  fee: number | null
}

export interface CreateRecurringRuleInput {
  /** Identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  name: string
  type: string
  accountId?: string | null
  destinationAccountId?: string | null
  categoryId?: string | null
  amount: number
  currency: string
  frequency: string
  interval?: number
  startDate?: string | null
  endDate?: string | null
  lastExecutionDate?: string | null
  nextRunDate?: string | null
  instrumentId?: string | null
  side?: string | null
  units?: number | null
  unitPrice?: number | null
  fee?: number | null
  time?: string | null
  status?: string
}

export interface UpdateRecurringRuleInput {
  name?: string
  type?: string
  accountId?: string | null
  destinationAccountId?: string | null
  categoryId?: string | null
  amount?: number
  currency?: string
  frequency?: string
  interval?: number
  startDate?: string | null
  endDate?: string | null
  lastExecutionDate?: string | null
  nextRunDate?: string | null
  instrumentId?: string | null
  side?: string | null
  units?: number | null
  unitPrice?: number | null
  fee?: number | null
  time?: string | null
  status?: string
}

function toRow(row: typeof recurringRules.$inferSelect): RecurringRuleRow {
  const { amountMinor, unitPrice, feeMinor, units, ...rest } = row
  return {
    ...rest,
    amount: fromMinorUnits(amountMinor, row.currency),
    units: units === null ? null : Number(units),
    unitPrice: unitPrice === null ? null : fromUnitPriceDecimal(unitPrice),
    fee: feeMinor === null ? null : fromMinorUnits(feeMinor, row.currency),
  }
}

/** The operation columns, in write shape — `null` on a non-investment rule. */
function operationValues(
  input: {
    instrumentId?: string | null
    side?: string | null
    units?: number | null
    unitPrice?: number | null
    fee?: number | null
    time?: string | null
  },
  type: string,
  currency: string,
) {
  if (!isTrade(type)) {
    return {
      instrumentId: null,
      side: null,
      units: null,
      unitPrice: null,
      feeMinor: null,
      time: input.time ?? null,
    }
  }
  return {
    instrumentId: input.instrumentId ?? null,
    side: input.side ?? null,
    units: input.units === null || input.units === undefined ? null : String(input.units),
    unitPrice:
      input.unitPrice === null || input.unitPrice === undefined
        ? null
        : toUnitPriceDecimal(input.unitPrice),
    feeMinor:
      input.fee === null || input.fee === undefined ? null : toMinorUnits(input.fee, currency),
    time: input.time ?? null,
  }
}

async function listByUserSql(db: Db, userId: string): Promise<RecurringRuleRow[]> {
  const rows = await db.select().from(recurringRules).where(eq(recurringRules.userId, userId))
  return rows.map(toRow)
}

async function getSql(db: Db, userId: string, id: string): Promise<RecurringRuleRow | undefined> {
  const [row] = await db
    .select()
    .from(recurringRules)
    .where(and(eq(recurringRules.id, id), eq(recurringRules.userId, userId)))
  return row ? toRow(row) : undefined
}

async function createSql(
  db: Db,
  userId: string,
  input: CreateRecurringRuleInput,
): Promise<RecurringRuleRow> {
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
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
    .insert(recurringRules)
    .values({
      ...clientIdentity(input.id),
      userId,
      name: input.name,
      type: input.type,
      accountId: input.accountId ?? null,
      destinationAccountId,
      categoryId: input.categoryId ?? null,
      amountMinor: toMinorUnits(input.amount, input.currency),
      currency: input.currency,
      frequency: input.frequency,
      interval: input.interval ?? 1,
      startDate: input.startDate ?? null,
      endDate: input.endDate ?? null,
      lastExecutionDate: input.lastExecutionDate ?? null,
      nextRunDate: input.nextRunDate ?? null,
      ...operationValues({ ...input, instrumentId }, input.type, input.currency),
      status: input.status ?? 'active',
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
  input: UpdateRecurringRuleInput,
  expectedVersion?: number,
): Promise<RecurringRuleRow | undefined> {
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
  const nextType = input.type ?? existing.type
  const nextAccountId = input.accountId === undefined ? existing.accountId : input.accountId
  const nextDestination = !carriesDestination(nextType)
    ? null
    : input.destinationAccountId === undefined
      ? nextType === existing.type
        ? existing.destinationAccountId
        : null
      : input.destinationAccountId
  let nextInstrumentId =
    !isTrade(nextType) || input.instrumentId === undefined ? null : input.instrumentId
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
      nextInstrumentId ?? (existing.type === nextType ? existing.instrumentId : null)
    if (!targetInstrumentId) {
      throw new RejectedCommandError('La inversión necesita su operación e instrumento.')
    }
    nextInstrumentId = await assertInstrumentTracked(db, userId, targetInstrumentId)
  }
  const [row] = await db
    .update(recurringRules)
    .set({
      name: input.name ?? existing.name,
      type: nextType,
      accountId: nextAccountId,
      destinationAccountId: nextDestination,
      categoryId: input.categoryId === undefined ? existing.categoryId : input.categoryId,
      amountMinor: toMinorUnits(nextAmount, nextCurrency),
      currency: nextCurrency,
      frequency: input.frequency ?? existing.frequency,
      interval: input.interval ?? existing.interval,
      startDate: input.startDate === undefined ? existing.startDate : input.startDate,
      endDate: input.endDate === undefined ? existing.endDate : input.endDate,
      lastExecutionDate:
        input.lastExecutionDate === undefined
          ? existing.lastExecutionDate
          : input.lastExecutionDate,
      nextRunDate: input.nextRunDate === undefined ? existing.nextRunDate : input.nextRunDate,
      ...operationValues(
        {
          instrumentId: nextInstrumentId,
          side: input.side === undefined ? existing.side : input.side,
          units: input.units === undefined ? existing.units : input.units,
          unitPrice: input.unitPrice === undefined ? existing.unitPrice : input.unitPrice,
          fee: input.fee === undefined ? existing.fee : input.fee,
          time: input.time === undefined ? existing.time : input.time,
        },
        nextType,
        nextCurrency,
      ),
      status: input.status ?? existing.status,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(recurringRules.id, id),
        eq(recurringRules.userId, userId),
        versionGuard(recurringRules.version, expectedVersion),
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
  if (
    existing.version !== undefined &&
    expectedVersion !== undefined &&
    existing.version !== expectedVersion
  ) {
    return false
  }
  // #656: only still-open unfulfilled occurrences disappear with the rule.
  // Fulfilled occurrences keep their history: `recurring_rule_id` becomes NULL
  // through the FK's ON DELETE SET NULL and their template/rule snapshot stays.
  await db
    .delete(pendingMovements)
    .where(
      and(
        eq(pendingMovements.recurringRuleId, id),
        eq(pendingMovements.userId, userId),
        ne(pendingMovements.status, 'confirmed'),
      ),
    )
  const deleted = await db
    .delete(recurringRules)
    .where(
      and(
        eq(recurringRules.id, id),
        eq(recurringRules.userId, userId),
        versionGuard(recurringRules.version, expectedVersion),
      ),
    )
    .returning({ id: recurringRules.id })
  return deleted.length > 0
}

async function bulkInsertSql(
  db: Db,
  userId: string,
  inputs: CreateRecurringRuleInput[],
): Promise<RecurringRuleRow[]> {
  if (inputs.length === 0) {
    return []
  }
  const now = nowIso()
  const rows = await db
    .insert(recurringRules)
    .values(
      inputs.map((input) => ({
        ...clientIdentity(input.id),
        userId,
        name: input.name,
        type: input.type,
        accountId: input.accountId ?? null,
        categoryId: input.categoryId ?? null,
        amountMinor: toMinorUnits(input.amount, input.currency),
        currency: input.currency,
        frequency: input.frequency,
        interval: input.interval ?? 1,
        startDate: input.startDate ?? null,
        endDate: input.endDate ?? null,
        lastExecutionDate: input.lastExecutionDate ?? null,
        nextRunDate: input.nextRunDate ?? null,
        ...operationValues(input, input.type, input.currency),
        status: input.status ?? 'active',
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
