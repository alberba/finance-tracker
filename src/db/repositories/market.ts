/**
 * Market data repository (#622, ADR 0012): the shared instrument catalog
 * (`marketInstruments`, unique by visible symbol + market, with provider
 * and ticker as its only price source) and the per-user tracking link
 * (`userInstruments`: identity and the last split reviewed).
 *
 * `marketInstruments` intentionally has no `user_id` column (shared
 * reference data, one XDWH row serves every user), so its methods do not
 * take a `userId`. `userInstruments` follows the usual `userId`-scoped
 * surface. Creating a tracking link either points at an existing catalog
 * row (`instrumentId`) or finds-or-creates the catalog row by its identity
 * (visible symbol + market) — a typed new symbol creates its instrument
 * with no provider involved.
 */

import { and, eq, inArray } from 'drizzle-orm'
import { lift } from '../database'
import { marketInstruments, userInstruments } from '../schema'
import type { InstrumentType } from '../../scripts/types'
import { marketKeyFor, normalizeSymbol } from '../../domain/investment/symbol-matching'
import {
  type Db,
  RejectedCommandError,
  chunkIds,
  clientIdentity,
  nowIso,
  versionGuard,
} from './shared'

export type MarketInstrumentRow = typeof marketInstruments.$inferSelect
export type UserInstrumentRow = typeof userInstruments.$inferSelect

export interface CreateMarketInstrumentInput {
  /** Catalog identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  symbol: string
  market?: string | null
  /** Instrument kind; crypto forces the `cripto` market. */
  type?: InstrumentType | null
  provider?: string | null
  quoteSymbol?: string | null
  name?: string | null
  currency: string
}

export interface UpdateMarketInstrumentInput {
  symbol?: string
  market?: string | null
  type?: InstrumentType | null
  provider?: string | null
  quoteSymbol?: string | null
  name?: string | null
  currency?: string
}

export interface CreateUserInstrumentInput {
  /** Tracking-row identity minted by the client (ADR 0001); optional for server-side writes. */
  id?: string
  /** Existing catalog row to track; with `symbol`, a new catalog row takes this id. */
  instrumentId?: string | null
  symbol?: string | null
  market?: string | null
  type?: InstrumentType | null
  provider?: string | null
  quoteSymbol?: string | null
  name?: string | null
  currency?: string | null
  /** ISO day of the last split the user reviewed. */
  reviewedSplit?: string | null
}

/**
 * What an edit of a tracking link may change: the catalog row's own fields
 * (the price source above all — a wrong ticker is fixed in the catalog for
 * everyone, #622) and the last split reviewed, which is the link's own.
 */
export interface UpdateUserInstrumentInput extends UpdateMarketInstrumentInput {
  reviewedSplit?: string | null
}

// -- market_instruments (global catalog) ----------------------------------------

async function listInstrumentsSql(db: Db): Promise<MarketInstrumentRow[]> {
  return db.select().from(marketInstruments)
}

async function getInstrumentSql(db: Db, id: string): Promise<MarketInstrumentRow | undefined> {
  const [row] = await db.select().from(marketInstruments).where(eq(marketInstruments.id, id))
  return row
}

/**
 * Batched form of {@link getInstrument} for bootstrap assembly: one query
 * for every tracked instrument instead of one query per instrument.
 */
async function listInstrumentsByIdsSql(db: Db, ids: string[]): Promise<MarketInstrumentRow[]> {
  if (ids.length === 0) {
    return []
  }
  const rows: MarketInstrumentRow[] = []
  for (const chunk of chunkIds(ids)) {
    rows.push(
      ...(await db.select().from(marketInstruments).where(inArray(marketInstruments.id, chunk))),
    )
  }
  return rows
}

/** The catalog row with this identity (visible symbol + market), if it exists. */
async function getInstrumentByIdentitySql(
  db: Db,
  symbol: string,
  market: string,
): Promise<MarketInstrumentRow | undefined> {
  const [row] = await db
    .select()
    .from(marketInstruments)
    .where(
      and(
        eq(marketInstruments.normalizedSymbol, normalizeSymbol(symbol)),
        eq(marketInstruments.market, market),
      ),
    )
  return row
}

async function createInstrumentSql(
  db: Db,
  input: CreateMarketInstrumentInput,
): Promise<MarketInstrumentRow> {
  const now = nowIso()
  const [row] = await db
    .insert(marketInstruments)
    .values({
      ...clientIdentity(input.id),
      symbol: normalizeSymbol(input.symbol),
      normalizedSymbol: normalizeSymbol(input.symbol),
      market: marketKeyFor(input.market, input.type),
      provider: input.provider ?? null,
      quoteSymbol: input.quoteSymbol?.trim() ? normalizeSymbol(input.quoteSymbol) : null,
      name: input.name ?? null,
      assetClass: input.type ?? null,
      currency: input.currency,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function updateInstrumentSql(
  db: Db,
  id: string,
  input: UpdateMarketInstrumentInput,
  existing?: MarketInstrumentRow,
): Promise<MarketInstrumentRow | undefined> {
  const current = existing ?? (await getInstrumentSql(db, id))
  if (!current) return undefined
  const symbol = input.symbol !== undefined ? normalizeSymbol(input.symbol) : current.symbol
  const type = input.type !== undefined ? input.type : current.assetClass
  const [row] = await db
    .update(marketInstruments)
    .set({
      symbol,
      normalizedSymbol: normalizeSymbol(symbol),
      market:
        input.market !== undefined || input.type !== undefined
          ? marketKeyFor(input.market ?? current.market, type)
          : current.market,
      provider: input.provider === undefined ? current.provider : input.provider,
      quoteSymbol:
        input.quoteSymbol === undefined
          ? current.quoteSymbol
          : input.quoteSymbol?.trim()
            ? normalizeSymbol(input.quoteSymbol)
            : null,
      name: input.name === undefined ? current.name : input.name,
      assetClass: type,
      currency: input.currency ?? current.currency,
      updatedAt: nowIso(),
    })
    .where(eq(marketInstruments.id, id))
    .returning()
  return row
}

/**
 * The catalog row for an identity, creating it when missing. An existing
 * row gains only the source fields it lacked (provider/ticker): identity
 * is never rewritten by a second creator.
 */
async function findOrCreateInstrumentSql(
  db: Db,
  input: CreateMarketInstrumentInput,
): Promise<MarketInstrumentRow> {
  const market = marketKeyFor(input.market, input.type)
  const existing = await getInstrumentByIdentitySql(db, input.symbol, market)
  if (existing) {
    const patch: UpdateMarketInstrumentInput = {}
    if (!existing.provider && input.provider) patch.provider = input.provider
    if (!existing.quoteSymbol && input.quoteSymbol) patch.quoteSymbol = input.quoteSymbol
    if (!existing.assetClass && input.type) patch.type = input.type
    return Object.keys(patch).length
      ? ((await updateInstrumentSql(db, existing.id, patch, existing)) ?? existing)
      : existing
  }
  const created = await createInstrumentSql(db, input).catch(async () => {
    // A concurrent creator won the identity: theirs is the row. A supplied
    // id already taken by another identity (a restore reusing ids) cannot
    // be honored either: create without it and let the caller remap.
    const byIdentity = await getInstrumentByIdentitySql(db, input.symbol, market)
    if (byIdentity) return byIdentity
    const { id: _ignoredId, ...withoutId } = input
    void _ignoredId
    return createInstrumentSql(db, withoutId).catch(async () =>
      getInstrumentByIdentitySql(db, input.symbol, market),
    )
  })
  if (!created) throw new RejectedCommandError('No se pudo crear el instrumento.')
  return created
}

// -- user_instruments (per-user tracking link) ------------------------------------

async function listUserInstrumentsByUserSql(db: Db, userId: string): Promise<UserInstrumentRow[]> {
  return db.select().from(userInstruments).where(eq(userInstruments.userId, userId))
}

async function getUserInstrumentSql(
  db: Db,
  userId: string,
  id: string,
): Promise<UserInstrumentRow | undefined> {
  const [row] = await db
    .select()
    .from(userInstruments)
    .where(and(eq(userInstruments.id, id), eq(userInstruments.userId, userId)))
  return row
}

async function getUserInstrumentByInstrumentSql(
  db: Db,
  userId: string,
  instrumentId: string,
): Promise<UserInstrumentRow | undefined> {
  const [row] = await db
    .select()
    .from(userInstruments)
    .where(and(eq(userInstruments.userId, userId), eq(userInstruments.instrumentId, instrumentId)))
  return row
}

/**
 * The catalog row a tracking create points at. Identity wins over the
 * client-minted id: another device may already have created this
 * (symbol, market) under a different id, and the catalog is unique by
 * identity — the supplied id is honored only when creating the row.
 */
async function resolveCatalogForCreateSql(
  db: Db,
  input: CreateUserInstrumentInput,
): Promise<MarketInstrumentRow> {
  if (input.symbol && input.currency) {
    return findOrCreateInstrumentSql(db, {
      id: input.instrumentId ?? undefined,
      symbol: input.symbol,
      market: input.market,
      type: input.type,
      provider: input.provider,
      quoteSymbol: input.quoteSymbol,
      name: input.name,
      currency: input.currency,
    })
  }
  if (input.instrumentId) {
    const existing = await getInstrumentSql(db, input.instrumentId)
    if (existing) return existing
    throw new RejectedCommandError('Instrumento no encontrado.')
  }
  throw new RejectedCommandError('Falta el símbolo del instrumento.')
}

/** The later of two days: a review made without connection does not undo another device's later one. */
function lastReviewed(saved: string | null, day: string | null | undefined): string | null {
  return day && (!saved || day > saved) ? day : saved
}

async function createUserInstrumentSql(
  db: Db,
  userId: string,
  input: CreateUserInstrumentInput,
): Promise<UserInstrumentRow> {
  const catalog = await resolveCatalogForCreateSql(db, input)
  const existing = await getUserInstrumentByInstrumentSql(db, userId, catalog.id)
  if (existing) {
    // Already tracked: a review made before knowing it is not lost.
    const reviewedSplit = lastReviewed(existing.reviewedSplit, input.reviewedSplit)
    if (reviewedSplit === existing.reviewedSplit) return existing
    return (await updateUserInstrumentSql(db, userId, existing.id, { reviewedSplit })) ?? existing
  }
  const now = nowIso()
  const [row] = await db
    .insert(userInstruments)
    .values({
      ...clientIdentity(input.id),
      userId,
      instrumentId: catalog.id,
      reviewedSplit: input.reviewedSplit ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

/** The tracking link for a catalog instrument, and whether the user did not track it yet. */
async function ensureUserInstrumentSql(
  db: Db,
  userId: string,
  instrumentId: string,
): Promise<{ userInstrument: UserInstrumentRow; created: boolean }> {
  const existing = await getUserInstrumentByInstrumentSql(db, userId, instrumentId)
  if (existing) return { userInstrument: existing, created: false }
  return {
    userInstrument: await createUserInstrumentSql(db, userId, { instrumentId }),
    created: true,
  }
}

async function updateUserInstrumentSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateUserInstrumentInput,
  expectedVersion?: number,
): Promise<UserInstrumentRow | undefined> {
  const existing = await getUserInstrumentSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  const { reviewedSplit, ...catalog } = input
  // The catalog is everyone's: reviewing a split does not touch it.
  if (Object.keys(catalog).length) await updateInstrumentSql(db, existing.instrumentId, catalog)
  const [row] = await db
    .update(userInstruments)
    .set({
      reviewedSplit: lastReviewed(existing.reviewedSplit, reviewedSplit),
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(userInstruments.id, id),
        eq(userInstruments.userId, userId),
        versionGuard(userInstruments.version, expectedVersion),
      ),
    )
    .returning()
  return row
}

async function removeUserInstrumentSql(
  db: Db,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<boolean> {
  const existing = await getUserInstrumentSql(db, userId, id)
  if (!existing) {
    return false
  }
  const deleted = await db
    .delete(userInstruments)
    .where(
      and(
        eq(userInstruments.id, id),
        eq(userInstruments.userId, userId),
        versionGuard(userInstruments.version, expectedVersion),
      ),
    )
    .returning({ id: userInstruments.id })
  return deleted.length > 0
}

export const listInstruments = lift(listInstrumentsSql)
export const getInstrument = lift(getInstrumentSql)
export const listInstrumentsByIds = lift(listInstrumentsByIdsSql)
export const getInstrumentByIdentity = lift(getInstrumentByIdentitySql)
export const createInstrument = lift(createInstrumentSql)
export const updateInstrument = lift(updateInstrumentSql)
export const findOrCreateInstrument = lift(findOrCreateInstrumentSql)
export const listUserInstrumentsByUser = lift(listUserInstrumentsByUserSql)
export const getUserInstrument = lift(getUserInstrumentSql)
export const createUserInstrument = lift(createUserInstrumentSql)
export const ensureUserInstrument = lift(ensureUserInstrumentSql)
export const updateUserInstrument = lift(updateUserInstrumentSql)
export const removeUserInstrument = lift(removeUserInstrumentSql)
