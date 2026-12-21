/**
 * Transactions + investment-trade-detail extension repository.
 *
 * The column translation lives only here (#623): `investmentTradeDetails.quantity`
 * and `unitPrice` are normalized decimal strings (see
 * `src/db/schema/transactions.ts`) and surface as the numbers
 * `units`/`unitPrice` through `src/lib/money.ts` (unit price keeps up to 12
 * decimals, #505); `feeMinor` goes through the money minor-unit boundary and
 * surfaces as `fee`. Above this repository the operation only ever speaks
 * `units`/`unitPrice`.
 */

import { and, eq, inArray, sql } from 'drizzle-orm'
import { lift } from '../database'
import { carriesDestination, isTrade, isTransfer } from '../../domain/transactions/movement-types'
import {
  fromMinorUnits,
  fromUnitPriceDecimal,
  toMinorUnits,
  toUnitPriceDecimal,
} from '../../lib/money'
import type { RemoteOperation } from '../../lib/bitvavo-types'
import {
  investmentTradeDetails,
  marketInstruments,
  movementLinks,
  syncCommands,
  transactions,
  userInstruments,
} from '../schema'
import {
  type Db,
  RejectedCommandError,
  assertOwnedReferences,
  assertInvestmentDestination,
  assertSavingAccounts,
  chunkIds,
  clientIdentity,
  nowIso,
  versionGuard,
} from './shared'

export type TransactionRow = Omit<typeof transactions.$inferSelect, 'amountMinor'> & {
  amount: number
}
export type InvestmentTradeDetailRow = Omit<
  typeof investmentTradeDetails.$inferSelect,
  'quantity' | 'unitPrice' | 'feeMinor'
> & {
  units: number
  unitPrice: number
  fee: number
}

/**
 * The operation ("Operación", CONTEXT.md) that gives an investment movement
 * its content. It travels inside the movement's own input, never as a command
 * of its own (ADR 0002), so amount and operation are written together or not
 * at all.
 */
export interface MovementOperationInput {
  /** Catalog instrument id (#622): every operation points at one. */
  instrumentId: string
  side: string
  units: number
  unitPrice: number
  fee: number
}

export interface CreateTransactionInput {
  /** Identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  accountId: string
  categoryId?: string | null
  /** Only a saving (cash account) or an investment (investment account) carries one; any other type stores null. */
  destinationAccountId?: string | null
  type: string
  date: string
  description?: string | null
  amount: number
  currency: string
  time?: string | null
  declared?: boolean
  accountingMonth?: number | null
  operation?: MovementOperationInput | null
  /** Provider identity of an imported movement (Bitvavo); only a backup restore sets it here. */
  externalId?: string | null
  remoteOperation?: RemoteOperation | null
}

export interface UpdateTransactionInput {
  accountId?: string
  categoryId?: string | null
  destinationAccountId?: string | null
  type?: string
  date?: string
  description?: string | null
  amount?: number
  currency?: string
  time?: string | null
  declared?: boolean
  accountingMonth?: number | null
  operation?: MovementOperationInput | null
}

function toTransactionRow(row: typeof transactions.$inferSelect): TransactionRow {
  return { ...row, amount: fromMinorUnits(row.amountMinor, row.currency) }
}

async function listByUserSql(db: Db, userId: string): Promise<TransactionRow[]> {
  const rows = await db.select().from(transactions).where(eq(transactions.userId, userId))
  return rows.map(toTransactionRow)
}

async function getSql(db: Db, userId: string, id: string): Promise<TransactionRow | undefined> {
  const [row] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.id, id), eq(transactions.userId, userId)))
  return row ? toTransactionRow(row) : undefined
}

async function createSql(
  db: Db,
  userId: string,
  input: CreateTransactionInput,
): Promise<TransactionRow> {
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
  })
  const destinationAccountId = carriesDestination(input.type)
    ? (input.destinationAccountId ?? null)
    : null
  if (isTransfer(input.type)) {
    if (!destinationAccountId) {
      throw new RejectedCommandError('El ahorro necesita una cuenta destino.')
    }
    await assertSavingAccounts(db, userId, { accountId: input.accountId, destinationAccountId })
  } else if (isTrade(input.type)) {
    // #622: una inversión nace con su cuenta y con su operación.
    if (!destinationAccountId) {
      throw new RejectedCommandError('La inversión necesita una cuenta destino.')
    }
    await assertInvestmentDestination(db, userId, destinationAccountId)
    if (!input.operation) {
      throw new RejectedCommandError('La inversión necesita su operación e instrumento.')
    }
  }
  const now = nowIso()
  const [row] = await db
    .insert(transactions)
    .values({
      ...clientIdentity(input.id),
      userId,
      accountId: input.accountId,
      categoryId: input.categoryId ?? null,
      destinationAccountId,
      type: input.type,
      date: input.date,
      description: input.description ?? null,
      amountMinor: toMinorUnits(input.amount, input.currency),
      currency: input.currency,
      time: input.time ?? null,
      declared: input.declared ?? false,
      accountingMonth: input.accountingMonth ?? null,
      externalId: input.externalId ?? null,
      remoteOperation: input.remoteOperation ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  await writeOperation(db, userId, row.id, input.type, input.currency, input.operation)
  return toTransactionRow(row)
}

/** Whether the movement is linked to a server-owned external record (#659). */
async function hasMovementLinkSql(db: Db, userId: string, transactionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: movementLinks.id })
    .from(movementLinks)
    .where(and(eq(movementLinks.userId, userId), eq(movementLinks.transactionId, transactionId)))
    .limit(1)
  return Boolean(row)
}

async function updateSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateTransactionInput,
  expectedVersion?: number,
): Promise<TransactionRow | undefined> {
  const existing = await getSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  const linked = await hasMovementLinkSql(db, userId, id)
  if (existing.remoteOperation || linked) {
    const allowed = new Set(['declared', 'description', 'categoryId'])
    if (Object.keys(input).some((key) => !allowed.has(key))) {
      throw new RejectedCommandError(
        existing.remoteOperation
          ? 'Bitvavo gobierna los campos financieros de este movimiento.'
          : 'El proveedor gobierna los campos financieros de este movimiento.',
      )
    }
  }
  await assertOwnedReferences(db, userId, {
    accountId: input.accountId,
    categoryId: input.categoryId,
  })
  const nextCurrency = input.currency ?? existing.currency
  const nextAmount = input.amount ?? existing.amount
  const nextType = input.type ?? existing.type
  const nextAccountId = input.accountId ?? existing.accountId
  // Another type drops the destination; staying keeps it unless the patch says otherwise.
  // Switching between saving and investment never carries the old one over: one is a
  // cash account and the other an investment account.
  const nextDestination = !carriesDestination(nextType)
    ? null
    : input.destinationAccountId === undefined
      ? nextType === existing.type
        ? existing.destinationAccountId
        : null
      : input.destinationAccountId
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
    // A destination already stored is not revalidated (an imported movement
    // may land in the configured account); a new one must be an investment account.
    if (nextDestination !== existing.destinationAccountId) {
      await assertInvestmentDestination(db, userId, nextDestination)
    }
  }
  const [row] = await db
    .update(transactions)
    .set({
      accountId: input.accountId ?? existing.accountId,
      categoryId: input.categoryId === undefined ? existing.categoryId : input.categoryId,
      destinationAccountId: nextDestination,
      type: nextType,
      date: input.date ?? existing.date,
      description: input.description === undefined ? existing.description : input.description,
      amountMinor: toMinorUnits(nextAmount, nextCurrency),
      currency: nextCurrency,
      time: input.time === undefined ? existing.time : input.time,
      declared: input.declared === undefined ? existing.declared : input.declared,
      accountingMonth:
        input.accountingMonth === undefined ? existing.accountingMonth : input.accountingMonth,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(transactions.id, id),
        eq(transactions.userId, userId),
        versionGuard(transactions.version, expectedVersion),
      ),
    )
    .returning()
  if (!row) {
    return undefined
  }
  // Same write as the amount: an edit can never leave the two disagreeing.
  await writeOperation(db, userId, row.id, nextType, nextCurrency, input.operation)
  return toTransactionRow(row)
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
  if (existing.remoteOperation)
    throw new RejectedCommandError('No se puede borrar un movimiento de Bitvavo.')
  if (await hasMovementLinkSql(db, userId, id))
    throw new RejectedCommandError('No se puede borrar un movimiento con vínculo externo.')
  // The FK has no ON DELETE CASCADE and SQLite enforces it.
  await db
    .delete(investmentTradeDetails)
    .where(
      and(eq(investmentTradeDetails.transactionId, id), eq(investmentTradeDetails.userId, userId)),
    )
  const deleted = await db
    .delete(transactions)
    .where(
      and(
        eq(transactions.id, id),
        eq(transactions.userId, userId),
        versionGuard(transactions.version, expectedVersion),
      ),
    )
    .returning({ id: transactions.id })
  return deleted.length > 0
}

async function bulkInsertSql(
  db: Db,
  userId: string,
  inputs: CreateTransactionInput[],
): Promise<TransactionRow[]> {
  if (inputs.length === 0) {
    return []
  }
  const now = nowIso()
  const rows = await db
    .insert(transactions)
    .values(
      inputs.map((input) => ({
        ...clientIdentity(input.id),
        userId,
        accountId: input.accountId,
        categoryId: input.categoryId ?? null,
        type: input.type,
        date: input.date,
        description: input.description ?? null,
        amountMinor: toMinorUnits(input.amount, input.currency),
        currency: input.currency,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .returning()
  return rows.map(toTransactionRow)
}

// -- investment_trade_details -------------------------------------------------

export interface CreateInvestmentTradeDetailInput {
  transactionId: string
  instrumentId: string
  side: string
  units: number
  unitPrice: number
  fee: number
  currency: string
}

function toInvestmentTradeDetailRow(
  row: typeof investmentTradeDetails.$inferSelect,
): InvestmentTradeDetailRow {
  const { quantity, unitPrice, feeMinor, ...rest } = row
  return {
    ...rest,
    units: Number(quantity),
    unitPrice: fromUnitPriceDecimal(unitPrice),
    fee: fromMinorUnits(feeMinor, row.currency),
  }
}

async function getTradeDetailByTransactionSql(
  db: Db,
  userId: string,
  transactionId: string,
): Promise<InvestmentTradeDetailRow | undefined> {
  const [row] = await db
    .select()
    .from(investmentTradeDetails)
    .where(
      and(
        eq(investmentTradeDetails.transactionId, transactionId),
        eq(investmentTradeDetails.userId, userId),
      ),
    )
  return row ? toInvestmentTradeDetailRow(row) : undefined
}

/**
 * Batched form of {@link getTradeDetailByTransaction} for bootstrap
 * assembly (audit §5.1): one query for every transaction's trade detail
 * instead of one query per transaction. Each transaction has at most one
 * trade detail, so the map is keyed one-to-one.
 */
async function listTradeDetailsByTransactionsSql(
  db: Db,
  userId: string,
  transactionIds: string[],
): Promise<Map<string, InvestmentTradeDetailRow>> {
  const byTransaction = new Map<string, InvestmentTradeDetailRow>()
  if (transactionIds.length === 0) {
    return byTransaction
  }
  const rows: (typeof investmentTradeDetails.$inferSelect)[] = []
  for (const chunk of chunkIds(transactionIds)) {
    rows.push(
      ...(await db
        .select()
        .from(investmentTradeDetails)
        .where(
          and(
            eq(investmentTradeDetails.userId, userId),
            inArray(investmentTradeDetails.transactionId, chunk),
          ),
        )),
    )
  }
  for (const row of rows) {
    const detail = toInvestmentTradeDetailRow(row)
    byTransaction.set(detail.transactionId, detail)
  }
  return byTransaction
}

async function createTradeDetailSql(
  db: Db,
  userId: string,
  input: CreateInvestmentTradeDetailInput,
): Promise<InvestmentTradeDetailRow> {
  const now = nowIso()
  const [row] = await db
    .insert(investmentTradeDetails)
    .values({
      userId,
      transactionId: input.transactionId,
      instrumentId: input.instrumentId,
      side: input.side,
      quantity: String(input.units),
      unitPrice: toUnitPriceDecimal(input.unitPrice),
      feeMinor: toMinorUnits(input.fee, input.currency),
      currency: input.currency,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return toInvestmentTradeDetailRow(row)
}

/**
 * Writes the operation that travels with a movement (ADR 0002): inserts it,
 * updates it in place, or — when the movement stops being an investment —
 * removes it. `undefined` means the caller said nothing about the operation
 * and the stored one is left alone; `null` means there is none.
 */
/**
 * The operation's instrument must exist in the catalog, and the user tracks
 * it: a ficha is created when missing, so a movement never points at an
 * instrument the person does not have (#622). Returns the catalog id to
 * store: a client-minted provisional id resolves through the applied
 * tracking-link create that carried it (its identity may have matched an
 * existing catalog row created elsewhere).
 */
async function assertInstrumentTracked(
  db: Db,
  userId: string,
  instrumentId: string,
): Promise<string> {
  const [catalog] = await db
    .select({ id: marketInstruments.id })
    .from(marketInstruments)
    .where(eq(marketInstruments.id, instrumentId))
  let resolvedId = instrumentId
  if (!catalog) {
    const mapped = await db
      .select({
        instrumentId: sql<string>`json_extract(${syncCommands.result}, '$.entity.instrumentId')`,
      })
      .from(syncCommands)
      .where(
        and(
          eq(syncCommands.userId, userId),
          eq(syncCommands.status, 'applied'),
          sql`json_extract(${syncCommands.payload}, '$.data.instrumentId') = ${instrumentId}`,
        ),
      )
      .limit(1)
    const mappedId = mapped[0]?.instrumentId
    if (!mappedId) throw new RejectedCommandError('Instrumento no encontrado.')
    const [existing] = await db
      .select({ id: marketInstruments.id })
      .from(marketInstruments)
      .where(eq(marketInstruments.id, mappedId))
    if (!existing) throw new RejectedCommandError('Instrumento no encontrado.')
    resolvedId = mappedId
  }
  const [link] = await db
    .select({ id: userInstruments.id })
    .from(userInstruments)
    .where(and(eq(userInstruments.userId, userId), eq(userInstruments.instrumentId, resolvedId)))
  if (!link) {
    const now = nowIso()
    await db
      .insert(userInstruments)
      .values({ userId, instrumentId: resolvedId, createdAt: now, updatedAt: now })
  }
  return resolvedId
}

async function writeOperation(
  db: Db,
  userId: string,
  transactionId: string,
  type: string,
  currency: string,
  operation: MovementOperationInput | null | undefined,
): Promise<void> {
  // Only an investment movement has an operation. Turning one into a gasto
  // drops it, even when the caller said nothing: otherwise the movement would
  // keep títulos and precio it no longer has any meaning for.
  if (!isTrade(type)) {
    const stale = await getTradeDetailByTransactionSql(db, userId, transactionId)
    if (stale) {
      await removeTradeDetailSql(db, userId, stale.id)
    }
    return
  }
  if (operation === undefined) {
    return
  }
  const existing = await getTradeDetailByTransactionSql(db, userId, transactionId)
  if (!operation) {
    if (existing) {
      await removeTradeDetailSql(db, userId, existing.id)
    }
    return
  }
  if (!['buy', 'sell', 'opening'].includes(operation.side)) {
    throw new RejectedCommandError('Lado de la operación no válido.')
  }
  if (!operation.instrumentId) {
    throw new RejectedCommandError('La operación necesita su instrumento.')
  }
  const instrumentId = await assertInstrumentTracked(db, userId, operation.instrumentId)
  const values = {
    instrumentId,
    side: operation.side,
    quantity: String(operation.units),
    unitPrice: toUnitPriceDecimal(operation.unitPrice),
    feeMinor: toMinorUnits(operation.fee, currency),
    currency,
    updatedAt: nowIso(),
  }
  if (existing) {
    await db
      .update(investmentTradeDetails)
      .set(values)
      .where(
        and(eq(investmentTradeDetails.id, existing.id), eq(investmentTradeDetails.userId, userId)),
      )
    return
  }
  await db.insert(investmentTradeDetails).values({
    ...values,
    userId,
    transactionId,
    createdAt: values.updatedAt,
  })
}

async function removeTradeDetailSql(db: Db, userId: string, id: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(investmentTradeDetails)
    .where(and(eq(investmentTradeDetails.id, id), eq(investmentTradeDetails.userId, userId)))
  if (!row) {
    return false
  }
  await db
    .delete(investmentTradeDetails)
    .where(and(eq(investmentTradeDetails.id, id), eq(investmentTradeDetails.userId, userId)))
  return true
}

export const listByUser = lift(listByUserSql)
export const get = lift(getSql)
export const create = lift(createSql)
export const update = lift(updateSql)
export const remove = lift(removeSql)
export const bulkInsert = lift(bulkInsertSql)
export const getTradeDetailByTransaction = lift(getTradeDetailByTransactionSql)
export const listTradeDetailsByTransactions = lift(listTradeDetailsByTransactionsSql)
export const createTradeDetail = lift(createTradeDetailSql)
export const removeTradeDetail = lift(removeTradeDetailSql)
