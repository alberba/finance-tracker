/**
 * Transactions + investment-trade-detail extension repository.
 *
 * The column translation lives only here (#623): `investmentTradeDetails.quantity`
 * and `unitPrice` are normalized decimal strings (see
 * `src/db/schema/transactions.ts`) and surface as the numbers
 * `units`/`unitPrice` through `src/lib/money.ts` (unit price keeps up to 12
 * decimals, #505); `feeMinor` goes through the money minor-unit boundary and
 * surfaces as `fee`; `exchangeRate` and `shownIn`, with the detail's currency,
 * surface as `exchange` (#694). Above this repository the operation only ever speaks
 * `units`/`unitPrice`.
 */

import { and, eq, sql } from 'drizzle-orm'
import { lift } from '../database'
import { carriesDestination, isTrade, isTransfer } from '../../domain/transactions/movement-types'
import {
  fromMinorUnits,
  fromUnitPriceDecimal,
  toMinorUnits,
  toUnitPriceDecimal,
} from '../../lib/money'
import type { OperationExchange } from '../../lib/operation'
import { uuidv7 } from '../../lib/server/uuidv7'
import {
  categories,
  investmentTradeDetails,
  movementLinks,
  pendingMovements,
  transactions,
  userInstruments,
} from '../schema'
import {
  type Db,
  ROWS_PER_INSERT,
  RejectedCommandError,
  RejectedRowError,
  assertOwnedReferences,
  assertInstrumentTracked,
  assertInvestmentDestination,
  assertSavingAccounts,
  parentFilter,
  clientIdentity,
  nowIso,
  versionGuard,
} from './shared'

export type TransactionRow = Omit<typeof transactions.$inferSelect, 'amountMinor'> & {
  amount: number
}
export type InvestmentTradeDetailRow = Omit<
  typeof investmentTradeDetails.$inferSelect,
  'quantity' | 'unitPrice' | 'feeMinor' | 'exchangeRate' | 'shownIn'
> & {
  units: number
  unitPrice: number
  fee: number
  /** Absent when price and fee are in the movement's own currency. */
  exchange?: OperationExchange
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
  /**
   * Price and fee are in another currency (#694); null, in the movement's. An update that
   * leaves it out is refused when the stored operation has one.
   */
  exchange?: OperationExchange | null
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
  /** The natural key of a subscription charge; fixed at creation, no update carries it. */
  subscriptionId?: string | null
  subscriptionChargeDate?: string | null
  operation?: MovementOperationInput | null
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

/**
 * Provider-governed financial fields of a movement linked to an external
 * record (#662). Local metadata (account, destination, category, description,
 * declared, accounting month and instrument link) is deliberately untouched:
 * the caller passes the local instrument id to preserve on the operation.
 */
export interface UpdateProviderFinancialsInput {
  date: string
  time: string | null
  amount: number
  currency: string
  operation: MovementOperationInput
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

/** The movement that already holds a subscription's charge, if any. */
async function findBySubscriptionChargeSql(
  db: Db,
  userId: string,
  subscriptionId: string,
  chargeDate: string,
): Promise<TransactionRow | undefined> {
  const [row] = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.userId, userId),
        eq(transactions.subscriptionId, subscriptionId),
        eq(transactions.subscriptionChargeDate, chargeDate),
      ),
    )
  return row ? toTransactionRow(row) : undefined
}

/** Checks what a new movement points at and returns the destination it is stored with. */
async function assertNewMovement(
  db: Db,
  userId: string,
  input: CreateTransactionInput,
): Promise<string | null> {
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
  return destinationAccountId
}

function newMovementValues(
  userId: string,
  input: CreateTransactionInput,
  destinationAccountId: string | null,
  now: string,
) {
  return {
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
    subscriptionId: input.subscriptionId ?? null,
    subscriptionChargeDate: input.subscriptionChargeDate ?? null,
    createdAt: now,
    updatedAt: now,
  }
}

async function createSql(
  db: Db,
  userId: string,
  input: CreateTransactionInput,
): Promise<TransactionRow> {
  const destinationAccountId = await assertNewMovement(db, userId, input)
  const [row] = await db
    .insert(transactions)
    .values(newMovementValues(userId, input, destinationAccountId, nowIso()))
    .returning()
  await writeOperation(db, userId, row.id, input.type, input.currency, input.operation)
  return toTransactionRow(row)
}

/**
 * Creates many movements with the same rules as {@link create}, and returns
 * their ids in the order given. Movements that point at the same rows are
 * checked once, so a backup of thousands does not hold the connection while
 * it asks the same questions for each.
 */
async function createManySql(
  db: Db,
  userId: string,
  inputs: readonly CreateTransactionInput[],
): Promise<{ id: string }[]> {
  const first = Date.now() - inputs.length
  const destinations = new Map<string, string | null>()
  const trackedInstruments = new Map<string, string>()
  const movements: (typeof transactions.$inferInsert & { id: string })[] = []
  const operations: (typeof investmentTradeDetails.$inferInsert)[] = []
  for (const [index, input] of inputs.entries()) {
    // The creation time breaks ties between operations of the same day: each keeps its place.
    const now = new Date(first + index).toISOString()
    try {
      const { accountId, categoryId, destinationAccountId, type, currency, operation } = input
      const checked = JSON.stringify([
        accountId,
        categoryId,
        destinationAccountId,
        type,
        !operation,
      ])
      let destination = destinations.get(checked)
      if (destination === undefined) {
        destination = await assertNewMovement(db, userId, input)
        destinations.set(checked, destination)
      }
      const id = input.id ?? uuidv7()
      movements.push({ ...newMovementValues(userId, input, destination, now), id })
      if (!isTrade(type) || !operation) continue
      const values = operationValues(operation, currency)
      let instrumentId = trackedInstruments.get(operation.instrumentId)
      if (!instrumentId) {
        instrumentId = await assertInstrumentTracked(db, userId, operation.instrumentId)
        trackedInstruments.set(operation.instrumentId, instrumentId)
      }
      operations.push({
        ...values,
        instrumentId,
        userId,
        transactionId: id,
        createdAt: now,
        updatedAt: now,
      })
    } catch (error) {
      if (error instanceof RejectedCommandError) throw new RejectedRowError(error.message, index)
      throw error
    }
  }
  for (let start = 0; start < movements.length; start += ROWS_PER_INSERT) {
    await db.insert(transactions).values(movements.slice(start, start + ROWS_PER_INSERT))
  }
  for (let start = 0; start < operations.length; start += ROWS_PER_INSERT) {
    await db.insert(investmentTradeDetails).values(operations.slice(start, start + ROWS_PER_INSERT))
  }
  return movements.map(({ id }) => ({ id }))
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

/**
 * The category an edit leaves. An edit carries only what changed, so its category may meet a type
 * another device chose, or the other way round: the type stays, and a category of another kind does
 * not get in or is taken out.
 */
async function categoryAfterEdit(
  db: Db,
  userId: string,
  existing: TransactionRow,
  { type, categoryId }: UpdateTransactionInput,
): Promise<string | null> {
  const next = categoryId === undefined ? existing.categoryId : categoryId
  const onlyCategory = type === undefined && categoryId !== undefined
  const onlyType = categoryId === undefined && type !== undefined && type !== existing.type
  if (!next || !(onlyCategory || onlyType)) return next
  const [category] = await db
    .select({ kind: categories.kind })
    .from(categories)
    .where(and(eq(categories.id, next), eq(categories.userId, userId)))
  if (!category || category.kind === (type ?? existing.type)) return next
  return onlyCategory ? existing.categoryId : null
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
  if (linked) {
    // Provider-governed movement: financial fields come from its external
    // record; local fields (description, category, declared, accounting
    // month, account and instrument) remain editable.
    const governed = ['type', 'date', 'amount', 'currency', 'time', 'destinationAccountId']
    if (Object.keys(input).some((key) => governed.includes(key))) {
      throw new RejectedCommandError(
        'El proveedor gobierna los campos financieros de este movimiento.',
      )
    }
    if (input.operation !== undefined) {
      const current = await getTradeDetailByTransactionSql(db, userId, id)
      if (!current || !input.operation) {
        throw new RejectedCommandError(
          'El proveedor gobierna los campos financieros de este movimiento.',
        )
      }
      const unchangedFinancials =
        input.operation.side === current.side &&
        input.operation.units === current.units &&
        input.operation.unitPrice === current.unitPrice &&
        input.operation.fee === current.fee &&
        !input.operation.exchange
      if (!unchangedFinancials) {
        throw new RejectedCommandError(
          'El proveedor gobierna los campos financieros de este movimiento.',
        )
      }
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
  const categoryId = await categoryAfterEdit(db, userId, existing, input)
  const [row] = await db
    .update(transactions)
    .set({
      accountId: input.accountId ?? existing.accountId,
      categoryId,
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

/**
 * Writes only the provider-governed financial values of a movement (#662),
 * preserving every locally chosen field and its instrument link. Used by the
 * reconciliation service when linking or correcting an external record; the
 * version guard and final returned row keep the sync publication honest.
 */
async function updateProviderFinancialsSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateProviderFinancialsInput,
  expectedVersion?: number,
): Promise<TransactionRow | undefined> {
  const existing = await getSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  if (!isTrade(existing.type)) {
    throw new RejectedCommandError('Solo una inversión admite valores financieros de proveedor.')
  }
  const [row] = await db
    .update(transactions)
    .set({
      date: input.date,
      time: input.time,
      amountMinor: toMinorUnits(input.amount, input.currency),
      currency: input.currency,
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
  await writeOperation(db, userId, row.id, existing.type, input.currency, input.operation)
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
  if (await hasMovementLinkSql(db, userId, id))
    throw new RejectedCommandError('No se puede borrar un movimiento con vínculo externo.')
  // #656: the occurrence linked to a deleted movement must not keep a dangling
  // `transaction_id`. Fulfilled occurrences with a living rule reopen so they
  // can be confirmed again; historical ones whose rule is gone are cancelled.
  const now = nowIso()
  await db
    .update(pendingMovements)
    .set({
      transactionId: null,
      status: sql`case when ${pendingMovements.recurringRuleId} is null then 'cancelled' else 'pending' end`,
      updatedAt: now,
      version: sql`${pendingMovements.version} + 1`,
    })
    .where(and(eq(pendingMovements.userId, userId), eq(pendingMovements.transactionId, id)))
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
  const { quantity, unitPrice, feeMinor, exchangeRate, shownIn, ...rest } = row
  return {
    ...rest,
    units: Number(quantity),
    unitPrice: fromUnitPriceDecimal(unitPrice),
    fee: fromMinorUnits(feeMinor, row.currency),
    ...(exchangeRate === null
      ? {}
      : {
          exchange: {
            currency: row.currency,
            rate: fromUnitPriceDecimal(exchangeRate),
            shownIn: shownIn === 'operation' ? ('operation' as const) : ('base' as const),
          },
        }),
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
  const wanted = new Set(transactionIds)
  const rows = await db
    .select()
    .from(investmentTradeDetails)
    .where(
      and(
        eq(investmentTradeDetails.userId, userId),
        parentFilter(investmentTradeDetails.transactionId, transactionIds),
      ),
    )
  for (const row of rows) {
    if (!wanted.has(row.transactionId)) continue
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

/** The columns of a valid operation of a movement in `currency`, all but its instrument. */
function operationValues(operation: MovementOperationInput, currency: string) {
  if (!['buy', 'sell', 'opening'].includes(operation.side)) {
    throw new RejectedCommandError('Lado de la operación no válido.')
  }
  if (!operation.instrumentId) {
    throw new RejectedCommandError('La operación necesita su instrumento.')
  }
  const { exchange } = operation
  if (exchange && exchange.currency === currency) {
    throw new RejectedCommandError('La operación ya está en la moneda del movimiento.')
  }
  const exchangeRate = exchange ? toUnitPriceDecimal(exchange.rate) : null
  // Below the twelve decimals it is stored with there is no rate left.
  if (exchangeRate === '0') {
    throw new RejectedCommandError('El cambio de la operación no es válido.')
  }
  const operationCurrency = exchange?.currency ?? currency
  return {
    side: operation.side,
    quantity: String(operation.units),
    unitPrice: toUnitPriceDecimal(operation.unitPrice),
    feeMinor: toMinorUnits(operation.fee, operationCurrency),
    currency: operationCurrency,
    exchangeRate,
    shownIn: exchange?.shownIn ?? null,
  }
}

/**
 * Writes the operation that travels with a movement (ADR 0002): inserts it,
 * updates it in place, or — when the movement stops being an investment —
 * removes it. `undefined` means the caller said nothing about the operation
 * and the stored one is left alone; `null` means there is none.
 */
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
  // Sent by a tab from before #694: the price would be read in the wrong currency.
  if (operation.exchange === undefined && existing?.exchange) {
    throw new RejectedCommandError(
      'Esta operación está en otra divisa y esta versión de la aplicación no la conoce. Recarga la página y repite el cambio.',
    )
  }
  const values = {
    ...operationValues(operation, currency),
    instrumentId: await assertInstrumentTracked(db, userId, operation.instrumentId),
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

export interface ProviderMovementDetailInput {
  instrumentId: string
  side: string
  quantity: string
  unitPrice: string
  fee: string
  currency: string
}

export interface WriteProviderMovementInput {
  id: string
  accountId: string
  destinationAccountId: string | null
  date: string
  time?: string | null
  amountMinor: number
  currency: string
  defaultDescription: string
  type?: string
  /** Bump and publish even when every stored value already matches (a new link). */
  forceUpdate?: boolean
  detail: ProviderMovementDetailInput
}

export interface ProviderMovementWriteResult {
  row: TransactionRow
  detail: InvestmentTradeDetailRow
  outcome: 'created' | 'updated' | 'unchanged'
}

/**
 * Server-owned write of a movement governed by a provider link: creates the
 * movement (or updates its financial fields and operation) while preserving
 * local metadata (description, category, declared, accounting month, account,
 * destination and instrument) on corrections and explicit links.
 */
async function writeProviderMovementSql(
  db: Db,
  userId: string,
  input: WriteProviderMovementInput,
): Promise<ProviderMovementWriteResult> {
  const [existing] = await db
    .select()
    .from(transactions)
    .where(and(eq(transactions.id, input.id), eq(transactions.userId, userId)))
  const [existingDetail] = existing
    ? await db
        .select()
        .from(investmentTradeDetails)
        .where(
          and(
            eq(investmentTradeDetails.transactionId, input.id),
            eq(investmentTradeDetails.userId, userId),
          ),
        )
    : []
  const now = nowIso()
  const amountMinor = input.amountMinor
  const unitPrice = toUnitPriceDecimal(input.detail.unitPrice)
  const feeMinor = toMinorUnits(input.detail.fee, input.detail.currency)

  if (!existing) {
    const [stored] = await db
      .insert(transactions)
      .values({
        id: input.id,
        userId,
        accountId: input.accountId,
        categoryId: null,
        destinationAccountId: input.destinationAccountId,
        type: input.type ?? 'investment',
        date: input.date,
        description: input.defaultDescription,
        amountMinor,
        currency: input.currency,
        time: input.time ?? null,
        declared: false,
        accountingMonth: null,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    const [detailRow] = await db
      .insert(investmentTradeDetails)
      .values({
        userId,
        transactionId: stored.id,
        instrumentId: input.detail.instrumentId,
        side: input.detail.side,
        quantity: input.detail.quantity,
        unitPrice,
        feeMinor,
        currency: input.detail.currency,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    return {
      row: toTransactionRow(stored),
      detail: toInvestmentTradeDetailRow(detailRow),
      outcome: 'created',
    }
  }

  const desired = {
    accountId: existing.accountId,
    destinationAccountId: existing.destinationAccountId ?? input.destinationAccountId,
    type: input.type ?? 'investment',
    date: input.date,
    description: existing.description ?? input.defaultDescription,
    amountMinor,
    currency: input.currency,
    time: input.time ?? null,
    instrumentId: existingDetail?.instrumentId ?? input.detail.instrumentId,
    side: input.detail.side,
    quantity: input.detail.quantity,
    unitPrice,
    feeMinor,
    detailCurrency: input.detail.currency,
  }
  const rowUnchanged =
    existing.accountId === desired.accountId &&
    existing.destinationAccountId === desired.destinationAccountId &&
    existing.type === desired.type &&
    existing.date === desired.date &&
    existing.description === desired.description &&
    existing.amountMinor === desired.amountMinor &&
    existing.currency === desired.currency &&
    existing.time === desired.time
  const detailUnchanged =
    existingDetail !== undefined &&
    existingDetail.instrumentId === desired.instrumentId &&
    existingDetail.side === desired.side &&
    existingDetail.quantity === desired.quantity &&
    existingDetail.unitPrice === desired.unitPrice &&
    existingDetail.feeMinor === desired.feeMinor &&
    existingDetail.currency === desired.detailCurrency &&
    existingDetail.exchangeRate === null
  if (rowUnchanged && detailUnchanged && existingDetail && !input.forceUpdate) {
    return {
      row: toTransactionRow(existing),
      detail: toInvestmentTradeDetailRow(existingDetail),
      outcome: 'unchanged',
    }
  }

  const [stored] = await db
    .update(transactions)
    .set({
      accountId: desired.accountId,
      destinationAccountId: desired.destinationAccountId,
      type: desired.type,
      date: desired.date,
      description: desired.description,
      amountMinor: desired.amountMinor,
      currency: desired.currency,
      time: desired.time,
      updatedAt: now,
      version: existing.version + 1,
    })
    .where(and(eq(transactions.id, input.id), eq(transactions.userId, userId)))
    .returning()
  let detailRow: typeof investmentTradeDetails.$inferSelect
  if (existingDetail) {
    const [updatedDetail] = await db
      .update(investmentTradeDetails)
      .set({
        instrumentId: desired.instrumentId,
        side: desired.side,
        quantity: desired.quantity,
        unitPrice: desired.unitPrice,
        feeMinor: desired.feeMinor,
        currency: desired.detailCurrency,
        // A provider's operation is in the movement's own currency.
        exchangeRate: null,
        shownIn: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(investmentTradeDetails.id, existingDetail.id),
          eq(investmentTradeDetails.userId, userId),
        ),
      )
      .returning()
    detailRow = updatedDetail
  } else {
    const [insertedDetail] = await db
      .insert(investmentTradeDetails)
      .values({
        userId,
        transactionId: input.id,
        instrumentId: desired.instrumentId,
        side: desired.side,
        quantity: desired.quantity,
        unitPrice: desired.unitPrice,
        feeMinor: desired.feeMinor,
        currency: desired.detailCurrency,
        createdAt: now,
        updatedAt: now,
      })
      .returning()
    detailRow = insertedDetail
  }
  return {
    row: toTransactionRow(stored),
    detail: toInvestmentTradeDetailRow(detailRow),
    outcome: 'updated',
  }
}

async function linkMovementInstrumentSql(
  db: Db,
  userId: string,
  transactionId: string,
  instrumentId: string,
): Promise<{ row: TransactionRow; detail: InvestmentTradeDetailRow }> {
  const existing = await getSql(db, userId, transactionId)
  if (!existing) {
    throw new RejectedCommandError('Movimiento no encontrado.')
  }
  if (!(await hasMovementLinkSql(db, userId, transactionId))) {
    throw new RejectedCommandError('El movimiento no tiene un vínculo con un proveedor externo.')
  }
  const [link] = await db
    .select({ id: userInstruments.id })
    .from(userInstruments)
    .where(and(eq(userInstruments.userId, userId), eq(userInstruments.instrumentId, instrumentId)))
    .limit(1)
  if (!link) {
    throw new RejectedCommandError('Instrumento no disponible para este usuario.')
  }
  const detail = await getTradeDetailByTransactionSql(db, userId, transactionId)
  if (!detail) {
    throw new RejectedCommandError('Operación ausente.')
  }
  const now = nowIso()
  const [stored] = await db
    .update(transactions)
    .set({ version: sql`${transactions.version} + 1`, updatedAt: now })
    .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
    .returning()
  if (!stored) {
    throw new RejectedCommandError('Movimiento no encontrado.')
  }
  const [rawDetail] = await db
    .update(investmentTradeDetails)
    .set({ instrumentId, updatedAt: now })
    .where(
      and(
        eq(investmentTradeDetails.transactionId, transactionId),
        eq(investmentTradeDetails.userId, userId),
      ),
    )
    .returning()
  return {
    row: toTransactionRow(stored),
    detail: rawDetail ? toInvestmentTradeDetailRow(rawDetail) : detail,
  }
}

export const listByUser = lift(listByUserSql)
export const get = lift(getSql)
export const findBySubscriptionCharge = lift(findBySubscriptionChargeSql)
export const create = lift(createSql)
export const createMany = lift(createManySql)
export const update = lift(updateSql)
export const updateProviderFinancials = lift(updateProviderFinancialsSql)
export const remove = lift(removeSql)
export const bulkInsert = lift(bulkInsertSql)
export const getTradeDetailByTransaction = lift(getTradeDetailByTransactionSql)
export const listTradeDetailsByTransactions = lift(listTradeDetailsByTransactionsSql)
export const createTradeDetail = lift(createTradeDetailSql)
export const removeTradeDetail = lift(removeTradeDetailSql)
export const writeProviderMovement = lift(writeProviderMovementSql)
export const linkMovementInstrument = lift(linkMovementInstrumentSql)
