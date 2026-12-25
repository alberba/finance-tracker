/** `pending_movements` repository — recurring occurrences with identity and history (#656). */

import { and, eq, ne } from 'drizzle-orm'
import { lift } from '../database'
import { carriesDestination, isTrade, isTransfer } from '../../domain/transactions/movement-types'
import {
  fromMinorUnits,
  fromUnitPriceDecimal,
  toMinorUnits,
  toUnitPriceDecimal,
} from '../../lib/money'
import { pendingMovements, recurringRules, transactions } from '../schema'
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
  /**
   * The rule that generated the occurrence. Nullable only for a fulfilled
   * occurrence preserved after its rule was deleted (history/import); client
   * creates always carry one.
   */
  recurringRuleId: string | null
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
  /** Snapshot of the rule at creation (JSON); derived from the rule when absent. */
  ruleSnapshot?: string | null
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
  ruleSnapshot?: string | null
  status?: string
}

export interface EnsurePendingMovementResult {
  occurrence: PendingMovementRow
  /** `false` when the natural key already existed (canonical row returned). */
  created: boolean
}

const PENDING_MOVEMENT_STATUSES = ['pending', 'confirmed', 'skipped', 'cancelled'] as const

function assertStatus(status: string): void {
  if (!(PENDING_MOVEMENT_STATUSES as readonly string[]).includes(status)) {
    throw new RejectedCommandError('Estado de ocurrencia no válido.')
  }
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

/** Serializes the rule as an opaque historical snapshot for its occurrences. */
function ruleSnapshotOf(rule: typeof recurringRules.$inferSelect): string {
  return JSON.stringify({
    id: rule.id,
    name: rule.name,
    type: rule.type,
    accountId: rule.accountId,
    destinationAccountId: rule.destinationAccountId,
    categoryId: rule.categoryId,
    amountMinor: rule.amountMinor,
    currency: rule.currency,
    frequency: rule.frequency,
    interval: rule.interval,
    startDate: rule.startDate,
    endDate: rule.endDate,
    lastExecutionDate: rule.lastExecutionDate,
    nextRunDate: rule.nextRunDate,
    instrumentId: rule.instrumentId,
    side: rule.side,
    units: rule.units,
    unitPrice: rule.unitPrice,
    feeMinor: rule.feeMinor,
    time: rule.time,
    status: rule.status,
  })
}

/** The occurrence template columns beyond amount/date, in write shape. */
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

/** The canonical occurrence of a rule and due date, if it exists. */
async function findByNaturalKeySql(
  db: Db,
  userId: string,
  recurringRuleId: string,
  dueDate: string,
): Promise<PendingMovementRow | undefined> {
  const [row] = await db
    .select()
    .from(pendingMovements)
    .where(
      and(
        eq(pendingMovements.userId, userId),
        eq(pendingMovements.recurringRuleId, recurringRuleId),
        eq(pendingMovements.dueDate, dueDate),
      ),
    )
    .limit(1)
  return row ? toRow(row) : undefined
}

/** The occurrence a movement fulfils, if any: at most one (#656). */
async function findByTransactionSql(
  db: Db,
  userId: string,
  transactionId: string,
): Promise<PendingMovementRow | undefined> {
  const [row] = await db
    .select()
    .from(pendingMovements)
    .where(
      and(eq(pendingMovements.userId, userId), eq(pendingMovements.transactionId, transactionId)),
    )
  return row ? toRow(row) : undefined
}

/**
 * Confirms the transaction link is valid before writing:
 * - the movement exists and belongs to the same user (no dangling links), and
 * - no other occurrence already points at it (at most one occurrence per
 *   movement; the UNIQUE index backs this up).
 */
async function assertTransactionLinkAvailable(
  db: Db,
  userId: string,
  transactionId: string | null | undefined,
  excludeOccurrenceId?: string,
): Promise<void> {
  if (!transactionId) return
  const [transaction] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
    .limit(1)
  if (!transaction) {
    throw new RejectedCommandError('El movimiento indicado no existe o no pertenece al usuario.')
  }
  const conditions = [
    eq(pendingMovements.userId, userId),
    eq(pendingMovements.transactionId, transactionId),
  ]
  if (excludeOccurrenceId) conditions.push(ne(pendingMovements.id, excludeOccurrenceId))
  const [linked] = await db
    .select({ id: pendingMovements.id })
    .from(pendingMovements)
    .where(and(...conditions))
    .limit(1)
  if (linked) {
    throw new RejectedCommandError('El movimiento ya está vinculado a otra ocurrencia.')
  }
}

async function prepareTemplateSql(
  db: Db,
  userId: string,
  input: CreatePendingMovementInput,
): Promise<{
  destinationAccountId: string | null
  instrumentId: string | null
  ruleSnapshot: string | null
}> {
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
  })
  let ruleSnapshot: string | null = null
  if (input.recurringRuleId) {
    const [rule] = await db
      .select()
      .from(recurringRules)
      .where(and(eq(recurringRules.id, input.recurringRuleId), eq(recurringRules.userId, userId)))
      .limit(1)
    if (!rule) {
      throw new RejectedCommandError(
        'La regla recurrente indicada no existe o no pertenece al usuario.',
      )
    }
    ruleSnapshot = ruleSnapshotOf(rule)
  } else if ((input.status ?? 'pending') !== 'confirmed') {
    throw new RejectedCommandError('La ocurrencia necesita su regla recurrente.')
  }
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
  return {
    destinationAccountId,
    instrumentId,
    ruleSnapshot: input.ruleSnapshot ?? ruleSnapshot,
  }
}

async function ensureSql(
  db: Db,
  userId: string,
  input: CreatePendingMovementInput,
): Promise<EnsurePendingMovementResult> {
  const status = input.status ?? 'pending'
  assertStatus(status)
  if (input.recurringRuleId) {
    const existing = await findByNaturalKeySql(db, userId, input.recurringRuleId, input.dueDate)
    if (existing) {
      return { occurrence: existing, created: false }
    }
  }
  if (input.id) {
    const existingById = await getSql(db, userId, input.id)
    if (existingById) {
      return { occurrence: existingById, created: false }
    }
  }
  const { destinationAccountId, instrumentId, ruleSnapshot } = await prepareTemplateSql(
    db,
    userId,
    input,
  )
  await assertTransactionLinkAvailable(db, userId, input.transactionId)
  const now = nowIso()
  const inserted = await db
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
      ruleSnapshot,
      status,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning()
  if (inserted[0]) {
    return { occurrence: toRow(inserted[0]), created: true }
  }
  // A concurrent writer won a UNIQUE race. Resolve the canonical row instead
  // of failing the command or inserting a duplicate.
  if (input.recurringRuleId) {
    const existing = await findByNaturalKeySql(db, userId, input.recurringRuleId, input.dueDate)
    if (existing) return { occurrence: existing, created: false }
  }
  if (input.id) {
    const existingById = await getSql(db, userId, input.id)
    if (existingById) return { occurrence: existingById, created: false }
  }
  if (input.transactionId) {
    const [linked] = await db
      .select()
      .from(pendingMovements)
      .where(
        and(
          eq(pendingMovements.userId, userId),
          eq(pendingMovements.transactionId, input.transactionId),
        ),
      )
      .limit(1)
    if (linked) {
      throw new RejectedCommandError('El movimiento ya está vinculado a otra ocurrencia.')
    }
  }
  throw new RejectedCommandError('No se pudo crear la ocurrencia.')
}

async function createSql(
  db: Db,
  userId: string,
  input: CreatePendingMovementInput,
): Promise<PendingMovementRow> {
  return (await ensureSql(db, userId, input)).occurrence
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
  if (input.status !== undefined) assertStatus(input.status)
  const nextStatus = input.status ?? existing.status
  // #657: a fulfilled occurrence is a historical link to its Movement. A
  // generic update cannot point it at another Movement or reopen it — not
  // even after ADR 0003 rebases a stale version over the current one.
  if (existing.status === 'confirmed') {
    const nextTransactionId =
      input.transactionId === undefined ? existing.transactionId : input.transactionId
    if (nextStatus !== 'confirmed') {
      throw new RejectedCommandError('Una ocurrencia cumplida no puede volver a otro estado.')
    }
    if (nextTransactionId !== existing.transactionId) {
      throw new RejectedCommandError('Una ocurrencia cumplida no puede cambiar de movimiento.')
    }
  }
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
  })
  const nextCurrency = input.currency ?? existing.currency
  const nextAmount = input.amount ?? existing.amount
  const nextType = input.type === undefined ? existing.type : input.type
  const nextAccountId = input.accountId === undefined ? existing.accountId : input.accountId
  // The due date is which occurrence this is; the day it was paid is the Movement's. Clients of
  // earlier versions confirm with the Movement's date as `dueDate`.
  const nextDueDate =
    nextStatus === 'confirmed' ? existing.dueDate : (input.dueDate ?? existing.dueDate)
  if (nextDueDate !== existing.dueDate && existing.recurringRuleId) {
    const collision = await findByNaturalKeySql(db, userId, existing.recurringRuleId, nextDueDate)
    if (collision && collision.id !== id) {
      throw new RejectedCommandError('Ya existe una ocurrencia para esa regla y fecha.')
    }
  }
  const nextDestination = !carriesDestination(nextType)
    ? null
    : input.destinationAccountId === undefined
      ? nextType === existing.type
        ? existing.destinationAccountId
        : null
      : input.destinationAccountId
  // One that will not become a movement needs nothing to become it: an old one
  // may lack its account or its instrument, and it still has to be closable.
  const discarded = nextStatus === 'skipped' || nextStatus === 'cancelled'
  let nextInstrumentId: string | null = null
  if (isTransfer(nextType)) {
    if (nextDestination) {
      await assertSavingAccounts(db, userId, {
        accountId: nextAccountId,
        destinationAccountId: nextDestination,
      })
    } else if (!discarded) {
      throw new RejectedCommandError('El ahorro necesita una cuenta destino.')
    }
  } else if (isTrade(nextType)) {
    if (!nextDestination && !discarded) {
      throw new RejectedCommandError('La inversión necesita una cuenta destino.')
    }
    if (nextDestination && nextDestination !== existing.destinationAccountId) {
      await assertInvestmentDestination(db, userId, nextDestination)
    }
    const targetInstrumentId =
      input.instrumentId === undefined
        ? existing.type === nextType
          ? existing.instrumentId
          : null
        : input.instrumentId
    if (targetInstrumentId) {
      nextInstrumentId = await assertInstrumentTracked(db, userId, targetInstrumentId)
    } else if (!discarded) {
      throw new RejectedCommandError('La inversión necesita su operación e instrumento.')
    }
  }
  if (input.transactionId !== undefined) {
    await assertTransactionLinkAvailable(db, userId, input.transactionId, id)
  }
  const [row] = await db
    .update(pendingMovements)
    .set({
      accountId: nextAccountId,
      destinationAccountId: nextDestination,
      categoryId: input.categoryId === undefined ? existing.categoryId : input.categoryId,
      amountMinor: toMinorUnits(nextAmount, nextCurrency),
      currency: nextCurrency,
      dueDate: nextDueDate,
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
      ruleSnapshot: input.ruleSnapshot === undefined ? existing.ruleSnapshot : input.ruleSnapshot,
      status: nextStatus,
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
  if (existing.status === 'confirmed') {
    throw new RejectedCommandError('Una ocurrencia cumplida no se puede borrar.')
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
        ruleSnapshot: input.ruleSnapshot ?? null,
        status: input.status ?? 'pending',
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning()
  return rows.map(toRow)
}

async function listByRuleSql(
  db: Db,
  userId: string,
  recurringRuleId: string,
): Promise<PendingMovementRow[]> {
  const rows = await db
    .select()
    .from(pendingMovements)
    .where(
      and(
        eq(pendingMovements.userId, userId),
        eq(pendingMovements.recurringRuleId, recurringRuleId),
      ),
    )
  return rows.map(toRow)
}

export const listByUser = lift(listByUserSql)
export const listByRule = lift(listByRuleSql)
export const get = lift(getSql)
export const findByNaturalKey = lift(findByNaturalKeySql)
export const findByTransaction = lift(findByTransactionSql)
export const create = lift(createSql)
export const ensure = lift(ensureSql)
export const update = lift(updateSql)
export const remove = lift(removeSql)
export const bulkInsert = lift(bulkInsertSql)
