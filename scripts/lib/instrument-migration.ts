/**
 * Migración de datos del Instrumento (#622, spec #626, ADR 0012), con plan
 * en seco previo al estilo de #558: se ejecuta sobre la base ya pasada por
 * `0001_instrumento_identidad.sql` (el catálogo ya tiene mercado y ticker,
 * pero la ficha conserva `quote_config`/`alias` y la operación su símbolo
 * suelto, que es de donde salen los datos a transformar) y deja la base
 * lista para `0002_instrumento_obligatorio.sql`.
 *
 * Por usuario (se lanza una vez por cuenta):
 * - El catálogo queda único por (símbolo visible, mercado): los duplicados
 *   por proveedor/ticker se fusionan en un superviviente y todas las
 *   fichas y operaciones se reapuntan a él.
 * - Toda operación de inversión apunta a un instrumento: el suyo, el del
 *   símbolo tecleado cuando el suyo no casa o falta, o uno nuevo creado
 *   para ese símbolo (sin consultar a ningún proveedor).
 * - Toda operación lleva su cuenta destino: la que ya tenga, la `alias` de
 *   la ficha de su instrumento, o la cuenta de inversión activa con el
 *   nombre de su categoría. Sin ninguna, la operación es un BLOQUEO.
 * - Los títulos iniciales/manuales de la ficha pasan a un movimiento de
 *   apertura (fecha, títulos y precio de coste, importe 0).
 *
 * Aplicar es idempotente: una segunda ejecución sale con el plan vacío.
 * Cada fila tocada sube su versión y entra en `sync_changes`.
 */

import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { fromMinorUnits, toMinorUnits } from '../../src/lib/money'
import { nestOperation, tradeDetailOf } from '../../src/lib/operation'
import {
  inferInstrumentType,
  marketKeyFor,
  normalizeSymbol,
  yahooQuoteSymbol,
} from '../../src/domain/investment/symbol-matching'
import { isInvestmentSide, type InstrumentType } from '../../src/scripts/types'

type Sqlite = Database.Database

interface CatalogRow {
  id: string
  symbol: string
  normalized_symbol: string
  market: string
  provider: string | null
  quote_symbol: string | null
  name: string | null
  asset_class: string | null
  currency: string
  created_at: string
  updated_at: string
}

interface FichaRow {
  id: string
  user_id: string
  instrument_id: string
  category_id: string | null
  alias: string | null
  quote_config: string | null
  created_at: string
}

interface AccountRow {
  id: string
  user_id: string
  name: string
  kind: string
  is_archived: number
}

interface TradeRow {
  id: string
  user_id: string
  account_id: string
  category_id: string | null
  destination_account_id: string | null
  type: string
  date: string
  description: string | null
  amount_minor: number
  currency: string
  time: string | null
  declared: number
  accounting_month: number | null
  external_id: string | null
  remote_operation: string | null
  created_at: string
  updated_at: string
  version: number
  detail_id: string
  instrument_id: string | null
  symbol: string | null
  side: string
  quantity: string
  price_minor: number
  fee_minor: number
  detail_currency: string
}

interface QuoteConfig {
  symbol?: string
  quoteSymbol?: string
  market?: string
  type?: string
  currency?: string
  provider?: string
  openingUnits?: number
  holdingUnits?: number
  holdingsAsOf?: string
}

interface Identity {
  symbol: string
  market: string
  type: InstrumentType
  provider: string | null
  quoteSymbol: string | null
  currency: string
}

export interface CatalogMerge {
  fromId: string
  toId: string
  symbol: string
  market: string
}

export interface CatalogUpdate {
  id: string
  from: Pick<CatalogRow, 'symbol' | 'normalized_symbol' | 'market' | 'provider' | 'quote_symbol'>
  to: Identity & { normalizedSymbol: string }
}

export interface NewInstrument {
  id: string
  symbol: string
  market: string
  type: InstrumentType
  currency: string
}

export interface MovementChange {
  userId: string
  transactionId: string
  date: string
  symbol: string
  fromInstrumentId: string | null
  toInstrumentId: string
  fromDestinationId: string | null
  toDestinationId: string | null
}

export interface OpeningMovement {
  id: string
  detailId: string
  userId: string
  userInstrumentId: string
  instrumentId: string
  symbol: string
  date: string
  units: number
  unitPrice: number
  currency: string
  destinationAccountId: string
  categoryId: string | null
}

export interface BlockedItem {
  kind: 'movement' | 'opening'
  ref: string
  reason: string
}

export interface InstrumentMigrationPlan {
  merges: CatalogMerge[]
  catalogUpdates: CatalogUpdate[]
  newInstruments: NewInstrument[]
  movements: MovementChange[]
  openings: OpeningMovement[]
  skippedOpenings: string[]
  blocked: BlockedItem[]
}

export interface InstrumentMigrationReport {
  mergesApplied: number
  catalogsUpdated: number
  instrumentsCreated: number
  movementsChanged: number
  openingsCreated: number
}

function parseConfig(raw: string | null): QuoteConfig | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as QuoteConfig) : null
  } catch {
    return null
  }
}

/** The visible symbol of a typed/provider symbol: pairs and Yahoo suffixes are not identity (#622). */
function visibleSymbolOf(typed: string, type: InstrumentType): string {
  const symbol = normalizeSymbol(typed)
  if (type === 'crypto') return symbol.replace(/[-/][A-Z]{3}$/, '')
  return symbol.replace(/\.[A-Z]{2,5}$/, '')
}

function tickerOf(
  config: QuoteConfig,
  visible: string,
  type: InstrumentType,
  currency: string,
): string {
  if (String(config.provider ?? '').toLowerCase() === 'yahoo') {
    return yahooQuoteSymbol({ symbol: visible, quoteSymbol: config.quoteSymbol, type, currency })
  }
  return normalizeSymbol(config.quoteSymbol || visible)
}

/** The identity a catalog row represents, from its fichas' private copies (or its own fields). */
function identityOfCatalog(catalog: CatalogRow, fichas: readonly FichaRow[]): Identity {
  const configs = fichas
    .map((ficha) => parseConfig(ficha.quote_config))
    .filter((config): config is QuoteConfig => !!config?.symbol)
  const config =
    configs.find((candidate) => String(candidate.provider ?? '').toLowerCase() === 'yahoo') ??
    configs[0]
  if (config) {
    const type = (config.type ?? catalog.asset_class ?? 'stock') as InstrumentType
    const visible = visibleSymbolOf(config.symbol ?? '', type)
    const currency = String(config.currency || catalog.currency || 'EUR').toUpperCase()
    return {
      symbol: visible,
      market: marketKeyFor(config.market, type),
      type,
      provider: config.provider ?? null,
      quoteSymbol: tickerOf(config, visible, type, currency),
      currency,
    }
  }
  const type = (catalog.asset_class ?? inferInstrumentType(catalog.symbol)) as InstrumentType
  const visible = visibleSymbolOf(catalog.symbol, type)
  return {
    symbol: visible,
    market: marketKeyFor(catalog.market, type),
    type,
    provider: catalog.provider,
    quoteSymbol: catalog.symbol ? normalizeSymbol(catalog.symbol) : null,
    currency: catalog.currency,
  }
}

const identityKey = (identity: Pick<Identity, 'symbol' | 'market'>) =>
  `${normalizeSymbol(identity.symbol)}|${identity.market}`

function loadAll(sqlite: Sqlite) {
  const catalogs = sqlite
    .prepare(`SELECT * FROM market_instruments`)
    .all() as unknown as CatalogRow[]
  const fichas = sqlite.prepare(`SELECT * FROM user_instruments`).all() as unknown as FichaRow[]
  const accounts = sqlite
    .prepare(`SELECT id, user_id, name, kind, is_archived FROM accounts`)
    .all() as unknown as AccountRow[]
  const categories = sqlite
    .prepare(`SELECT id, user_id, name FROM categories`)
    .all() as unknown as Array<{ id: string; user_id: string; name: string }>
  const trades = sqlite
    .prepare(
      `SELECT t.id, t.user_id, t.account_id, t.category_id, t.destination_account_id, t.type,
              t.date, t.description, t.amount_minor, t.currency, t.time, t.declared,
              t.accounting_month, t.external_id, t.remote_operation, t.created_at, t.updated_at,
              t.version, d.id AS detail_id, d.instrument_id, d.symbol, d.side, d.quantity,
              d.price_minor, d.fee_minor, d.currency AS detail_currency
         FROM investment_trade_details d
         JOIN transactions t ON t.id = d.transaction_id
        ORDER BY t.date, t.id`,
    )
    .all() as unknown as TradeRow[]
  return { catalogs, fichas, accounts, categories, trades }
}

export function buildInstrumentMigrationPlan(
  sqlite: Sqlite,
  userId: string,
): InstrumentMigrationPlan {
  const columns = sqlite.prepare(`PRAGMA table_info(user_instruments)`).all() as unknown as Array<{
    name: string
  }>
  if (!columns.some((column) => column.name === 'quote_config')) {
    throw new Error(
      'La base ya está en la forma final (sin quote_config): la migración de datos debe correr antes de 0002.',
    )
  }
  const { catalogs, fichas, accounts, categories, trades } = loadAll(sqlite)
  const catalogById = new Map(catalogs.map((catalog) => [catalog.id, catalog]))
  const fichasByCatalog = new Map<string, FichaRow[]>()
  for (const ficha of fichas) {
    const group = fichasByCatalog.get(ficha.instrument_id) ?? []
    group.push(ficha)
    fichasByCatalog.set(ficha.instrument_id, group)
  }

  // 1) Catalog identity groups and survivors.
  const identityByCatalog = new Map<string, Identity>()
  for (const catalog of catalogs) {
    identityByCatalog.set(
      catalog.id,
      identityOfCatalog(catalog, fichasByCatalog.get(catalog.id) ?? []),
    )
  }
  const groups = new Map<string, CatalogRow[]>()
  for (const catalog of catalogs) {
    const key = identityKey(identityByCatalog.get(catalog.id)!)
    const group = groups.get(key) ?? []
    group.push(catalog)
    groups.set(key, group)
  }
  const survivorById = new Map<string, string>()
  const finalById = new Map<string, Identity>()
  const merges: CatalogMerge[] = []
  const catalogUpdates: CatalogUpdate[] = []
  for (const group of groups.values()) {
    const ranked = [...group].toSorted((a, b) => {
      const rank = (catalog: CatalogRow) => {
        const identity = identityByCatalog.get(catalog.id)!
        const providerRank =
          String(identity.provider ?? '').toLowerCase() === 'yahoo' ? 0 : identity.provider ? 1 : 2
        return providerRank
      }
      return (
        rank(a) - rank(b) ||
        (fichasByCatalog.get(b.id)?.length ?? 0) - (fichasByCatalog.get(a.id)?.length ?? 0) ||
        a.id.localeCompare(b.id)
      )
    })
    const survivor = ranked[0]
    const identity = identityByCatalog.get(survivor.id)!
    for (const catalog of group) {
      survivorById.set(catalog.id, survivor.id)
      finalById.set(catalog.id, identity)
      if (catalog.id !== survivor.id) {
        merges.push({
          fromId: catalog.id,
          toId: survivor.id,
          symbol: identity.symbol,
          market: identity.market,
        })
      }
    }
    const normalized = normalizeSymbol(identity.symbol)
    if (
      survivor.symbol !== identity.symbol ||
      survivor.normalized_symbol !== normalized ||
      survivor.market !== identity.market ||
      survivor.provider !== identity.provider ||
      survivor.quote_symbol !== identity.quoteSymbol
    ) {
      catalogUpdates.push({
        id: survivor.id,
        from: {
          symbol: survivor.symbol,
          normalized_symbol: survivor.normalized_symbol,
          market: survivor.market,
          provider: survivor.provider,
          quote_symbol: survivor.quote_symbol,
        },
        to: { ...identity, normalizedSymbol: normalized },
      })
    }
  }
  const survivorIdentity = (catalogId: string) => finalById.get(catalogId)!

  // Every ficha after the merge points at its survivor (for alias lookups).
  const fichaByUserInstrument = new Map<string, FichaRow>() // `${user}|${survivorId}` → ficha
  for (const ficha of fichas) {
    const survivor = survivorById.get(ficha.instrument_id)
    if (survivor) fichaByUserInstrument.set(`${ficha.user_id}|${survivor}`, ficha)
  }

  const accountsByUser = new Map<string, AccountRow[]>()
  for (const account of accounts) {
    const group = accountsByUser.get(account.user_id) ?? []
    group.push(account)
    accountsByUser.set(account.user_id, group)
  }
  const categoryNameById = new Map(categories.map((category) => [category.id, category.name]))

  function resolveDestination(
    ownerId: string,
    instrumentId: string,
    categoryId: string | null,
  ): string | undefined {
    const own = accountsByUser.get(ownerId) ?? []
    const ficha = fichaByUserInstrument.get(`${ownerId}|${instrumentId}`)
    if (ficha?.alias && own.some((account) => account.id === ficha.alias)) return ficha.alias
    const categoryName = categoryId ? categoryNameById.get(categoryId) : undefined
    if (categoryName) {
      const named = own.filter(
        (account) =>
          account.kind === 'investment' &&
          !account.is_archived &&
          account.name.trim().toLowerCase() === categoryName.trim().toLowerCase(),
      )
      if (named.length === 1) return named[0].id
      if (named.length > 1) return undefined
    }
    return undefined
  }

  // 2) New instruments for typed symbols with no catalog match.
  const newByIdentity = new Map<string, NewInstrument>()
  const blocked: BlockedItem[] = []
  function resolveBySymbol(
    typedRaw: string,
    ownerId: string,
    currency: string,
    categoryName?: string,
  ): string | null {
    const typed = normalizeSymbol(typedRaw)
    // A bare `ETH`/`BTC` is only recognizable as crypto from its context
    // (the trade's category): the pairs Bitvavo sends carry no quote currency.
    const type =
      categoryName?.trim().toLowerCase() === 'crypto' ? 'crypto' : inferInstrumentType(typed)
    const visible = visibleSymbolOf(typed, type)
    const candidates = [...groups.entries()]
      .filter(
        ([, group]) =>
          identityKey(identityByCatalog.get(group[0].id)!) ===
          `${visible}|${marketKeyFor('', type)}`,
      )
      .map(([, group]) => survivorById.get(group[0].id)!)
    const tracked = candidates.filter((id) => fichaByUserInstrument.has(`${ownerId}|${id}`))
    if (tracked.length === 1) return tracked[0]
    const pool = tracked.length > 1 ? tracked : candidates
    if (pool.length === 1) return pool[0]
    if (pool.length > 1) return null // ambiguo: el llamador decide (bloqueo solo del usuario objetivo)
    const key = `${visible}|${marketKeyFor('', type)}`
    let created = newByIdentity.get(key)
    if (!created) {
      created = {
        id: randomUUID(),
        symbol: visible,
        market: marketKeyFor('', type),
        type,
        currency: String(currency || 'EUR').toUpperCase(),
      }
      newByIdentity.set(key, created)
    }
    return created.id
  }

  // 3) Movements.
  const movements: MovementChange[] = []
  const resolvedByTrade = new Map<string, string>() // transactionId → final instrument id
  for (const trade of trades) {
    const isTargetUser = trade.user_id === userId
    let target: string | null = null
    const typed = trade.symbol ? normalizeSymbol(trade.symbol) : ''
    if (trade.instrument_id && catalogById.has(trade.instrument_id)) {
      const identity = survivorIdentity(trade.instrument_id)
      const currentVisible = identity.symbol
      if (
        !typed ||
        typed === currentVisible ||
        visibleSymbolOf(typed, inferInstrumentType(typed)) === currentVisible
      ) {
        target = survivorById.get(trade.instrument_id)!
      }
    }
    if (!target && typed) {
      target = resolveBySymbol(
        typed,
        trade.user_id,
        trade.detail_currency,
        trade.category_id ? categoryNameById.get(trade.category_id) : undefined,
      )
    }
    if (!target && trade.instrument_id && catalogById.has(trade.instrument_id)) {
      target = survivorById.get(trade.instrument_id)!
    }
    if (!target) {
      if (isTargetUser) {
        blocked.push({ kind: 'movement', ref: trade.id, reason: 'sin instrumento resoluble' })
      }
      continue
    }
    resolvedByTrade.set(trade.id, target)
    let destination = trade.destination_account_id
    if (isTargetUser && !destination) {
      destination = resolveDestination(trade.user_id, target, trade.category_id) ?? null
      if (!destination) {
        blocked.push({
          kind: 'movement',
          ref: trade.id,
          reason: 'sin cuenta destino (ni alias de la ficha ni categoría) para una inversión',
        })
        continue
      }
    }
    if (
      target !== trade.instrument_id ||
      (isTargetUser && destination !== trade.destination_account_id)
    ) {
      movements.push({
        userId: trade.user_id,
        transactionId: trade.id,
        date: trade.date,
        symbol: survivorIdentity(target)?.symbol ?? target,
        fromInstrumentId: trade.instrument_id,
        toInstrumentId: target,
        fromDestinationId: trade.destination_account_id,
        toDestinationId: destination,
      })
    }
  }

  // 4) Opening movements from the fichas' stored units (target user only).
  const openings: OpeningMovement[] = []
  const skippedOpenings: string[] = []
  const now = new Date().toISOString()
  void now
  for (const ficha of fichas) {
    if (ficha.user_id !== userId) continue
    const config = parseConfig(ficha.quote_config)
    if (!config) continue
    const survivor = survivorById.get(ficha.instrument_id)
    if (!survivor) continue
    const identity = survivorIdentity(survivor)
    const ownTrades = trades.filter(
      (trade) => trade.user_id === userId && resolvedByTrade.get(trade.id) === survivor,
    )
    if (ownTrades.some((trade) => trade.side === 'opening')) continue // ya migrado
    let units: number | null = null
    let date: string | null = null
    const netUntil = (cutoff: string) =>
      ownTrades
        .filter((trade) => trade.date <= cutoff)
        .reduce((sum, trade) => {
          const quantity = Number(trade.quantity)
          return sum + (trade.side === 'sell' ? -quantity : quantity)
        }, 0)
    if (config.holdingUnits !== undefined && config.holdingsAsOf) {
      const delta = Number(config.holdingUnits) - netUntil(config.holdingsAsOf)
      if (delta > 0) {
        units = delta
        date = config.holdingsAsOf
      } else {
        skippedOpenings.push(
          `${identity.symbol}: el snapshot manual (${config.holdingUnits}) no supera lo ya apuntado hasta ${config.holdingsAsOf}`,
        )
        continue
      }
    } else if (config.openingUnits !== undefined && Number(config.openingUnits) > 0) {
      units = Number(config.openingUnits)
      date = config.holdingsAsOf ?? ownTrades[0]?.date ?? ficha.created_at.slice(0, 10)
    }
    if (units === null || !date) continue
    const destination = resolveDestination(userId, survivor, ficha.category_id)
    if (!destination) {
      blocked.push({
        kind: 'opening',
        ref: ficha.id,
        reason: `la apertura de ${identity.symbol} no tiene cuenta destino`,
      })
      continue
    }
    const priced = ownTrades.filter(
      (trade) => trade.date <= date! && trade.side !== 'sell' && Number(trade.quantity) > 0,
    )
    const pricedUnits = priced.reduce((sum, trade) => sum + Number(trade.quantity), 0)
    const unitPrice = pricedUnits
      ? priced.reduce(
          (sum, trade) =>
            sum + Number(trade.quantity) * fromMinorUnits(trade.price_minor, trade.detail_currency),
          0,
        ) / pricedUnits
      : ownTrades.find((trade) => trade.side !== 'sell')
        ? fromMinorUnits(
            ownTrades.find((trade) => trade.side !== 'sell')!.price_minor,
            ownTrades.find((trade) => trade.side !== 'sell')!.detail_currency,
          )
        : 0
    openings.push({
      id: randomUUID(),
      detailId: randomUUID(),
      userId,
      userInstrumentId: ficha.id,
      instrumentId: survivor,
      symbol: identity.symbol,
      date: date!,
      units,
      unitPrice,
      currency: String(config.currency || identity.currency || 'EUR').toUpperCase(),
      destinationAccountId: destination,
      categoryId: ficha.category_id,
    })
  }

  return {
    merges,
    catalogUpdates,
    newInstruments: [...newByIdentity.values()],
    movements,
    openings,
    skippedOpenings,
    blocked,
  }
}

export function assertInstrumentMigrationExecutable(plan: InstrumentMigrationPlan): void {
  if (plan.blocked.length) {
    const list = plan.blocked.map((b) => `  ${b.ref}: ${b.reason}`).join('\n')
    throw new Error(
      `La migración tiene ${plan.blocked.length} bloqueo(s), resuélvelos antes de ejecutar:\n${list}`,
    )
  }
}

export function formatInstrumentMigrationPlan(plan: InstrumentMigrationPlan): string {
  const lines: string[] = []
  lines.push(`Instrumentos nuevos: ${plan.newInstruments.length}`)
  for (const created of plan.newInstruments) {
    lines.push(
      `  ${created.symbol} · mercado ${created.market || '—'} · ${created.type} · ${created.id}`,
    )
  }
  lines.push(`Fusiones de catálogo: ${plan.merges.length}`)
  for (const merge of plan.merges) {
    lines.push(`  ${merge.symbol} (${merge.market || '—'}): ${merge.fromId} → ${merge.toId}`)
  }
  lines.push(`Correcciones de catálogo: ${plan.catalogUpdates.length}`)
  for (const update of plan.catalogUpdates) {
    lines.push(
      `  ${update.id}: ${update.from.symbol}|${update.from.market} → ${update.to.symbol}|${update.to.market}` +
        (update.to.provider
          ? ` · fuente ${update.to.provider}${update.to.quoteSymbol ? `/${update.to.quoteSymbol}` : ''}`
          : ' · sin fuente'),
    )
  }
  lines.push(`Movimientos a reapuntar: ${plan.movements.length}`)
  for (const movement of plan.movements) {
    lines.push(`  ${movement.transactionId} · ${movement.date} · ${movement.symbol}`)
    if (movement.fromInstrumentId !== movement.toInstrumentId) {
      lines.push(
        `    instrumento: ${movement.fromInstrumentId ?? 'ninguno'} → ${movement.toInstrumentId}`,
      )
    }
    if (movement.fromDestinationId !== movement.toDestinationId) {
      lines.push(
        `    cuenta: ${movement.fromDestinationId ?? 'ninguna'} → ${movement.toDestinationId}`,
      )
    }
  }
  lines.push(`Aperturas a crear: ${plan.openings.length}`)
  for (const opening of plan.openings) {
    lines.push(
      `  ${opening.symbol}: ${opening.units} títulos a ${opening.unitPrice} el ${opening.date} en ${opening.destinationAccountId}`,
    )
  }
  for (const skipped of plan.skippedOpenings) lines.push(`  Apertura omitida: ${skipped}`)
  lines.push(`Bloqueos: ${plan.blocked.length}`)
  for (const blocked of plan.blocked)
    lines.push(`  BLOQUEO ${blocked.kind} ${blocked.ref}: ${blocked.reason}`)
  return lines.join('\n')
}

function bumpAndPublish(
  sqlite: Sqlite,
  userId: string,
  entityType: string,
  entityId: string,
  changeType: 'upsert' | 'remove',
  payload: unknown,
  now: string,
): void {
  sqlite
    .prepare(
      `INSERT INTO user_revisions (user_id, revision, updated_at) VALUES (?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET revision = revision + 1, updated_at = excluded.updated_at`,
    )
    .run(userId, now)
  const row = sqlite
    .prepare(`SELECT revision FROM user_revisions WHERE user_id = ?`)
    .get(userId) as { revision: number }
  sqlite
    .prepare(
      `INSERT INTO sync_changes (id, user_id, revision, entity_type, entity_id, change_type, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      userId,
      row.revision,
      entityType,
      entityId,
      changeType,
      JSON.stringify(payload),
      now,
    )
}

function transactionPayload(sqlite: Sqlite, transactionId: string): Record<string, unknown> {
  const row = sqlite
    .prepare(`SELECT * FROM transactions WHERE id = ?`)
    .get(transactionId) as unknown as Record<string, unknown> & {
    amount_minor: number
    currency: string
    remote_operation: string | null
  }
  const detail = sqlite
    .prepare(`SELECT * FROM investment_trade_details WHERE transaction_id = ?`)
    .get(transactionId) as unknown as Record<string, unknown> | undefined
  const { amount_minor: _amountMinor, remote_operation: _remote, ...rest } = row
  void _amountMinor
  void _remote
  // The published row speaks the Operation module's vocabulary (#623); the
  // pre-0002 `symbol` column rides along for clients that still read it.
  let tradeDetail: Record<string, unknown> | null = null
  if (detail) {
    const operation = nestOperation({
      instrumentId: detail.instrument_id as string,
      side:
        typeof detail.side === 'string' && isInvestmentSide(detail.side) ? detail.side : undefined,
      units: Number(detail.quantity),
      unitPrice: fromMinorUnits(detail.price_minor as number, detail.currency as string),
      fee: fromMinorUnits(detail.fee_minor as number, detail.currency as string),
    })
    if (operation) {
      tradeDetail = {
        ...tradeDetailOf(operation, detail.currency as string),
        ...(typeof detail.symbol === 'string' && detail.symbol ? { symbol: detail.symbol } : {}),
      }
    }
  }
  return {
    ...rest,
    amount: fromMinorUnits(row.amount_minor, row.currency),
    remoteOperation: row.remote_operation ? JSON.parse(row.remote_operation as string) : null,
    tradeDetail,
  }
}

export function applyInstrumentMigrationPlan(
  sqlite: Sqlite,
  userId: string,
  plan: InstrumentMigrationPlan,
): InstrumentMigrationReport {
  assertInstrumentMigrationExecutable(plan)
  const report: InstrumentMigrationReport = {
    mergesApplied: 0,
    catalogsUpdated: 0,
    instrumentsCreated: 0,
    movementsChanged: 0,
    openingsCreated: 0,
  }
  const now = new Date().toISOString()
  const run = sqlite.transaction(() => {
    // New catalog rows first: movements may point at them below.
    for (const created of plan.newInstruments) {
      sqlite
        .prepare(
          `INSERT INTO market_instruments (id, symbol, normalized_symbol, market, provider, quote_symbol, name, asset_class, currency, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
        )
        .run(
          created.id,
          created.symbol,
          normalizeSymbol(created.symbol),
          created.market,
          created.type,
          created.currency,
          now,
          now,
        )
      report.instrumentsCreated++
    }
    for (const update of plan.catalogUpdates) {
      const current = sqlite
        .prepare(`SELECT normalized_symbol, market FROM market_instruments WHERE id = ?`)
        .get(update.id) as { normalized_symbol: string; market: string } | undefined
      if (
        !current ||
        current.normalized_symbol !== update.from.normalized_symbol ||
        current.market !== update.from.market
      ) {
        throw new Error(
          `El instrumento ${update.id} cambió desde que se calculó el plan; vuelve a simularlo.`,
        )
      }
      sqlite
        .prepare(
          `UPDATE market_instruments SET symbol = ?, normalized_symbol = ?, market = ?, provider = ?, quote_symbol = ?, asset_class = ?, currency = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          update.to.symbol,
          update.to.normalizedSymbol,
          update.to.market,
          update.to.provider,
          update.to.quoteSymbol,
          update.to.type,
          update.to.currency,
          now,
          update.id,
        )
      report.catalogsUpdated++
    }
    // Movement instrument/destination changes, with stale checks.
    for (const movement of plan.movements) {
      const current = sqlite
        .prepare(
          `SELECT t.destination_account_id, d.instrument_id FROM transactions t
             JOIN investment_trade_details d ON d.transaction_id = t.id WHERE t.id = ?`,
        )
        .get(movement.transactionId) as
        { destination_account_id: string | null; instrument_id: string | null } | undefined
      if (
        !current ||
        current.instrument_id !== movement.fromInstrumentId ||
        current.destination_account_id !== movement.fromDestinationId
      ) {
        throw new Error(
          `El movimiento ${movement.transactionId} cambió desde que se calculó el plan; vuelve a simularlo.`,
        )
      }
      sqlite
        .prepare(
          `UPDATE investment_trade_details SET instrument_id = ?, updated_at = ? WHERE transaction_id = ?`,
        )
        .run(movement.toInstrumentId, now, movement.transactionId)
      // Make sure the movement's owner tracks the instrument afterwards.
      sqlite
        .prepare(
          `INSERT INTO user_instruments (id, user_id, instrument_id, category_id, alias, quote_config, created_at, updated_at, version)
           SELECT ?, ?, ?, NULL, NULL, NULL, ?, ?, 1
            WHERE NOT EXISTS (SELECT 1 FROM user_instruments WHERE user_id = ? AND instrument_id = ?)`,
        )
        .run(
          randomUUID(),
          movement.userId,
          movement.toInstrumentId,
          now,
          now,
          movement.userId,
          movement.toInstrumentId,
        )
      sqlite
        .prepare(
          `UPDATE transactions SET destination_account_id = ?, version = version + 1, updated_at = ? WHERE id = ?`,
        )
        .run(movement.toDestinationId, now, movement.transactionId)
      bumpAndPublish(
        sqlite,
        movement.userId,
        'transaction',
        movement.transactionId,
        'upsert',
        transactionPayload(sqlite, movement.transactionId),
        now,
      )
      report.movementsChanged++
    }
    // Fichas pointing at merged-away catalog rows move to the survivor; a
    // user who already tracks it loses the duplicate link.
    for (const merge of plan.merges) {
      const links = sqlite
        .prepare(`SELECT id, user_id FROM user_instruments WHERE instrument_id = ?`)
        .all(merge.fromId) as unknown as Array<{ id: string; user_id: string }>
      for (const link of links) {
        const existing = sqlite
          .prepare(`SELECT id FROM user_instruments WHERE user_id = ? AND instrument_id = ?`)
          .get(link.user_id, merge.toId) as { id: string } | undefined
        if (existing) {
          sqlite.prepare(`DELETE FROM user_instruments WHERE id = ?`).run(link.id)
          bumpAndPublish(sqlite, link.user_id, 'userInstrument', link.id, 'remove', null, now)
        } else {
          sqlite
            .prepare(
              `UPDATE user_instruments SET instrument_id = ?, version = version + 1, updated_at = ? WHERE id = ?`,
            )
            .run(merge.toId, now, link.id)
          const row = sqlite.prepare(`SELECT * FROM user_instruments WHERE id = ?`).get(link.id)
          bumpAndPublish(sqlite, link.user_id, 'userInstrument', link.id, 'upsert', row, now)
        }
      }
      sqlite.prepare(`DELETE FROM market_instruments WHERE id = ?`).run(merge.fromId)
      report.mergesApplied++
    }
    // Opening movements.
    for (const opening of plan.openings) {
      const existing = sqlite
        .prepare(
          `SELECT 1 FROM investment_trade_details d JOIN transactions t ON t.id = d.transaction_id
            WHERE t.user_id = ? AND d.instrument_id = ? AND d.side = 'opening'`,
        )
        .get(opening.userId, opening.instrumentId)
      if (existing) continue
      sqlite
        .prepare(
          `INSERT INTO transactions (id, user_id, account_id, category_id, destination_account_id, type, date, description, amount_minor, currency, time, declared, accounting_month, external_id, remote_operation, created_at, updated_at, version)
           VALUES (?, ?, ?, ?, ?, 'investment', ?, ?, 0, ?, NULL, 0, NULL, NULL, NULL, ?, ?, 1)`,
        )
        .run(
          opening.id,
          opening.userId,
          opening.destinationAccountId,
          opening.categoryId,
          opening.destinationAccountId,
          opening.date,
          `Apertura ${opening.symbol}`,
          opening.currency,
          now,
          now,
        )
      sqlite
        .prepare(
          `INSERT INTO investment_trade_details (id, user_id, transaction_id, instrument_id, symbol, side, quantity, price_minor, fee_minor, currency, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, 'opening', ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          opening.detailId,
          opening.userId,
          opening.id,
          opening.instrumentId,
          String(opening.units),
          toMinorUnits(opening.unitPrice, opening.currency),
          opening.currency,
          now,
          now,
        )
      bumpAndPublish(
        sqlite,
        opening.userId,
        'transaction',
        opening.id,
        'upsert',
        transactionPayload(sqlite, opening.id),
        now,
      )
      report.openingsCreated++
    }
    void userId
  })
  run()
  return report
}
