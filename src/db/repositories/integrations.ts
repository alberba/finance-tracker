/**
 * Generic integration repository (#659): connections, canonical provider
 * operations and movement provenance links. Provider is data; no literal or
 * type of any provider lives here. These are server-owned records: the sync
 * command contract never writes them, only the integration engine and backup
 * import do, through this module.
 */

import { and, eq, getTableColumns, isNull, lte, or, sql } from 'drizzle-orm'
import { lift } from '../database'
import {
  integrationAuditEvents,
  integrationConnections,
  integrationPreviews,
  marketInstruments,
  movementLinks,
  providerOperations,
  transactions,
} from '../schema'
import type {
  IntegrationPreview,
  IntegrationSyncCounts,
  IntegrationSyncStatus,
  MovementLinkRole,
  ProviderOperationCompatibility,
  ProviderOperationSide,
} from '../../lib/integration-types'
import { toCanonicalDecimal, toUnitPriceDecimal } from '../../lib/money'
import {
  type Db,
  RejectedCommandError,
  assertOwnedReferences,
  clientIdentity,
  nowIso,
  runInTransaction,
  versionGuard,
} from './shared'

type IntegrationConnectionTableRow = typeof integrationConnections.$inferSelect
export type IntegrationConnectionRow = Omit<
  IntegrationConnectionTableRow,
  'lockToken' | 'lockUntil'
>
export type ProviderOperationRow = typeof providerOperations.$inferSelect
export type MovementLinkRow = typeof movementLinks.$inferSelect
export type IntegrationPreviewRow = typeof integrationPreviews.$inferSelect
export type IntegrationAuditRow = typeof integrationAuditEvents.$inferSelect

function toConnectionRow(row: IntegrationConnectionTableRow): IntegrationConnectionRow {
  const { lockToken: _lockToken, lockUntil: _lockUntil, ...rest } = row
  void _lockToken
  void _lockUntil
  return rest
}

// -- integration_connections --------------------------------------------------

export interface CreateIntegrationConnectionInput {
  id?: string
  provider: string
  accountId?: string | null
  settings?: Record<string, unknown> | null
  cursor?: string | null
  lastAttemptAt?: string | null
  lastAttemptStatus?: IntegrationSyncStatus | null
  lastError?: string | null
  lastSuccessAt?: string | null
  lastCounts?: Record<string, number> | null
  needsAttention?: boolean
}

export interface UpdateIntegrationConnectionInput {
  accountId?: string | null
  settings?: Record<string, unknown> | null
  cursor?: string | null
  lastAttemptAt?: string | null
  lastAttemptStatus?: IntegrationSyncStatus | null
  lastError?: string | null
  lastSuccessAt?: string | null
  lastCounts?: Record<string, number> | null
  needsAttention?: boolean
}

async function listConnectionsByUserSql(
  db: Db,
  userId: string,
): Promise<IntegrationConnectionRow[]> {
  const rows = await db
    .select()
    .from(integrationConnections)
    .where(eq(integrationConnections.userId, userId))
  return rows.map(toConnectionRow)
}

async function getConnectionSql(
  db: Db,
  userId: string,
  id: string,
): Promise<IntegrationConnectionRow | undefined> {
  const [row] = await db
    .select()
    .from(integrationConnections)
    .where(and(eq(integrationConnections.id, id), eq(integrationConnections.userId, userId)))
  return row ? toConnectionRow(row) : undefined
}

async function createConnectionSql(
  db: Db,
  userId: string,
  input: CreateIntegrationConnectionInput,
): Promise<IntegrationConnectionRow> {
  if (!input.provider.trim()) {
    throw new RejectedCommandError('La conexión necesita su proveedor.')
  }
  if (input.accountId) {
    await assertOwnedReferences(db, userId, { accountId: input.accountId })
  }
  const now = nowIso()
  const [row] = await db
    .insert(integrationConnections)
    .values({
      ...clientIdentity(input.id),
      userId,
      provider: input.provider,
      accountId: input.accountId ?? null,
      settings: input.settings ?? null,
      cursor: input.cursor ?? null,
      lastAttemptAt: input.lastAttemptAt ?? null,
      lastAttemptStatus: input.lastAttemptStatus ?? null,
      lastError: input.lastError ?? null,
      lastSuccessAt: input.lastSuccessAt ?? null,
      lastCounts: input.lastCounts ?? null,
      needsAttention: input.needsAttention ?? false,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return toConnectionRow(row)
}

async function updateConnectionSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateIntegrationConnectionInput,
  expectedVersion?: number,
): Promise<IntegrationConnectionRow | undefined> {
  const existing = await getConnectionSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  if (input.accountId !== undefined && input.accountId !== null) {
    await assertOwnedReferences(db, userId, { accountId: input.accountId })
  }
  const [row] = await db
    .update(integrationConnections)
    .set({
      accountId: input.accountId === undefined ? existing.accountId : input.accountId,
      settings: input.settings === undefined ? existing.settings : input.settings,
      cursor: input.cursor === undefined ? existing.cursor : input.cursor,
      lastAttemptAt:
        input.lastAttemptAt === undefined ? existing.lastAttemptAt : input.lastAttemptAt,
      lastAttemptStatus:
        input.lastAttemptStatus === undefined
          ? existing.lastAttemptStatus
          : input.lastAttemptStatus,
      lastError: input.lastError === undefined ? existing.lastError : input.lastError,
      lastSuccessAt:
        input.lastSuccessAt === undefined ? existing.lastSuccessAt : input.lastSuccessAt,
      lastCounts: input.lastCounts === undefined ? existing.lastCounts : input.lastCounts,
      needsAttention:
        input.needsAttention === undefined ? existing.needsAttention : input.needsAttention,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(integrationConnections.id, id),
        eq(integrationConnections.userId, userId),
        versionGuard(integrationConnections.version, expectedVersion),
      ),
    )
    .returning()
  return row ? toConnectionRow(row) : undefined
}

async function removeConnectionSql(
  db: Db,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<boolean> {
  const existing = await getConnectionSql(db, userId, id)
  if (!existing) {
    return false
  }
  const deleted = await db
    .delete(integrationConnections)
    .where(
      and(
        eq(integrationConnections.id, id),
        eq(integrationConnections.userId, userId),
        versionGuard(integrationConnections.version, expectedVersion),
      ),
    )
    .returning({ id: integrationConnections.id })
  return deleted.length > 0
}

// -- connection lease and range closure --------------------------------------

async function acquireConnectionLeaseSql(
  db: Db,
  userId: string,
  connectionId: string,
  token: string,
  now: number,
  ttlMs: number,
): Promise<boolean> {
  const rows = await db
    .update(integrationConnections)
    .set({ lockToken: token, lockUntil: now + ttlMs })
    .where(
      and(
        eq(integrationConnections.id, connectionId),
        eq(integrationConnections.userId, userId),
        or(isNull(integrationConnections.lockToken), lte(integrationConnections.lockUntil, now)),
      ),
    )
    .returning({ id: integrationConnections.id })
  return rows.length > 0
}

async function renewConnectionLeaseSql(
  db: Db,
  userId: string,
  connectionId: string,
  token: string,
  now: number,
  ttlMs: number,
): Promise<boolean> {
  const rows = await db
    .update(integrationConnections)
    .set({ lockUntil: now + ttlMs })
    .where(
      and(
        eq(integrationConnections.id, connectionId),
        eq(integrationConnections.userId, userId),
        eq(integrationConnections.lockToken, token),
      ),
    )
    .returning({ id: integrationConnections.id })
  return rows.length > 0
}

async function releaseConnectionLeaseSql(
  db: Db,
  userId: string,
  connectionId: string,
  token: string,
): Promise<void> {
  await db
    .update(integrationConnections)
    .set({ lockToken: null, lockUntil: 0 })
    .where(
      and(
        eq(integrationConnections.id, connectionId),
        eq(integrationConnections.userId, userId),
        eq(integrationConnections.lockToken, token),
      ),
    )
}

export interface ConnectionRangeCompletion {
  /** New checkpoint; omitted or null keeps the stored cursor untouched. */
  nextCursor?: string | null
  /** Connection version the range was read with; the cursor stays put if it changed since. */
  connectionVersion: number
  counts: IntegrationSyncCounts
  status: IntegrationSyncStatus
  attemptAt: string
  successAt: string
  previewId?: string
}

async function finishConnectionRangeSql(
  db: Db,
  userId: string,
  connectionId: string,
  token: string,
  completion: ConnectionRangeCompletion,
): Promise<IntegrationConnectionRow | undefined> {
  return runInTransaction(db, async (tx) => {
    const [updated] = await tx
      .update(integrationConnections)
      .set({
        ...(completion.nextCursor
          ? {
              cursor: sql`case when ${integrationConnections.version} = ${completion.connectionVersion} then ${completion.nextCursor} else ${integrationConnections.cursor} end`,
            }
          : {}),
        lastAttemptAt: completion.attemptAt,
        lastAttemptStatus: completion.status,
        lastError: null,
        lastSuccessAt: completion.successAt,
        lastCounts: { ...completion.counts },
        needsAttention: false,
        updatedAt: completion.attemptAt,
      })
      .where(
        and(
          eq(integrationConnections.id, connectionId),
          eq(integrationConnections.userId, userId),
          eq(integrationConnections.lockToken, token),
        ),
      )
      .returning()
    if (!updated) return undefined
    if (completion.previewId) {
      await tx
        .update(integrationPreviews)
        .set({
          status: 'complete',
          updatedAt: completion.attemptAt,
          version: sql`${integrationPreviews.version} + 1`,
        })
        .where(
          and(
            eq(integrationPreviews.id, completion.previewId),
            eq(integrationPreviews.userId, userId),
            eq(integrationPreviews.connectionId, connectionId),
          ),
        )
    }
    return toConnectionRow(updated)
  })
}

async function recordConnectionFailureSql(
  db: Db,
  userId: string,
  connectionId: string,
  failure: { status: 'failed' | 'attention'; error: string; at: string },
): Promise<void> {
  await db
    .update(integrationConnections)
    .set({
      lastAttemptAt: failure.at,
      lastAttemptStatus: failure.status,
      lastError: failure.error,
      ...(failure.status === 'attention' ? { needsAttention: true } : {}),
      updatedAt: failure.at,
    })
    .where(
      and(eq(integrationConnections.id, connectionId), eq(integrationConnections.userId, userId)),
    )
}

// -- integration_previews -----------------------------------------------------

export interface CreateIntegrationPreviewInput {
  id?: string
  connectionId: string
  provider: string
  connectionVersion: number
  from: number
  to: number
  preview: IntegrationPreview
}

async function createPreviewSql(
  db: Db,
  userId: string,
  input: CreateIntegrationPreviewInput,
): Promise<IntegrationPreviewRow> {
  const now = nowIso()
  const [row] = await db
    .insert(integrationPreviews)
    .values({
      ...clientIdentity(input.id),
      userId,
      connectionId: input.connectionId,
      provider: input.provider,
      status: 'pending',
      connectionVersion: input.connectionVersion,
      rangeFrom: input.from,
      rangeTo: input.to,
      preview: input.preview,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function getPreviewSql(
  db: Db,
  userId: string,
  id: string,
): Promise<IntegrationPreviewRow | undefined> {
  const [row] = await db
    .select()
    .from(integrationPreviews)
    .where(and(eq(integrationPreviews.userId, userId), eq(integrationPreviews.id, id)))
  return row
}

async function reservePreviewSql(
  db: Db,
  userId: string,
  id: string,
  resolutions: string,
): Promise<IntegrationPreviewRow | undefined> {
  const [row] = await db
    .update(integrationPreviews)
    .set({
      status: 'processing',
      resolutions,
      updatedAt: nowIso(),
      version: sql`${integrationPreviews.version} + 1`,
    })
    .where(and(eq(integrationPreviews.userId, userId), eq(integrationPreviews.id, id)))
    .returning()
  return row
}

async function removePreviewsByConnectionSql(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<void> {
  await db
    .delete(integrationPreviews)
    .where(
      and(
        eq(integrationPreviews.userId, userId),
        eq(integrationPreviews.connectionId, connectionId),
      ),
    )
}

// -- integration_audit_events ------------------------------------------------

export type IntegrationAuditAction =
  'configure' | 'credential_read' | 'sync' | 'disconnect' | 'migrate'
export type IntegrationAuditOutcome = 'success' | 'warning' | 'failed' | 'attention'
export type IntegrationAuditDetail = Record<string, string | number | boolean>

export interface RecordIntegrationAuditInput {
  provider: string
  action: IntegrationAuditAction
  outcome: IntegrationAuditOutcome
  detail?: IntegrationAuditDetail
}

async function recordIntegrationAuditSql(
  db: Db,
  userId: string,
  input: RecordIntegrationAuditInput,
): Promise<void> {
  await db.insert(integrationAuditEvents).values({
    id: crypto.randomUUID(),
    userId,
    provider: input.provider,
    action: input.action,
    outcome: input.outcome,
    detail: input.detail ?? {},
    createdAt: Date.now(),
  })
}

async function listIntegrationAuditSql(
  db: Db,
  userId: string,
  provider?: string,
): Promise<IntegrationAuditRow[]> {
  const rows = await db
    .select()
    .from(integrationAuditEvents)
    .where(
      provider
        ? and(
            eq(integrationAuditEvents.userId, userId),
            eq(integrationAuditEvents.provider, provider),
          )
        : eq(integrationAuditEvents.userId, userId),
    )
    .orderBy(integrationAuditEvents.createdAt)
  return rows
}

// -- provider_operations ------------------------------------------------------

export interface CreateProviderOperationInput {
  id?: string
  connectionId: string
  provider: string
  externalId: string
  executedAt?: string | null
  timeZone?: string | null
  side?: ProviderOperationSide | null
  instrumentId?: string | null
  symbol?: string | null
  quantity?: string | number | null
  unitPrice?: string | number | null
  fee?: string | number | null
  amount?: string | number | null
  currency?: string | null
  compatibility?: ProviderOperationCompatibility
  compatibilityReason?: string | null
}

export interface UpdateProviderOperationInput {
  executedAt?: string | null
  timeZone?: string | null
  side?: ProviderOperationSide | null
  instrumentId?: string | null
  symbol?: string | null
  quantity?: string | number | null
  unitPrice?: string | number | null
  fee?: string | number | null
  amount?: string | number | null
  currency?: string | null
  compatibility?: ProviderOperationCompatibility
  compatibilityReason?: string | null
}

function normalizeDecimal(
  value: string | number | null | undefined,
  mode: 'unitPrice' | 'exact',
): string | null {
  if (value === null || value === undefined) {
    return null
  }
  try {
    return mode === 'unitPrice' ? toUnitPriceDecimal(value) : toCanonicalDecimal(value)
  } catch {
    throw new RejectedCommandError('El registro externo contiene un decimal no válido.')
  }
}

function normalizedOperationFields(input: {
  executedAt?: string | null
  timeZone?: string | null
  side?: ProviderOperationSide | null
  instrumentId?: string | null
  symbol?: string | null
  quantity?: string | number | null
  unitPrice?: string | number | null
  fee?: string | number | null
  amount?: string | number | null
  currency?: string | null
  compatibility?: ProviderOperationCompatibility
  compatibilityReason?: string | null
}) {
  return {
    executedAt: input.executedAt ?? null,
    timeZone: input.timeZone ?? null,
    side: input.side ?? null,
    instrumentId: input.instrumentId ?? null,
    symbol: input.symbol ?? null,
    quantity: normalizeDecimal(input.quantity, 'exact'),
    unitPrice: normalizeDecimal(input.unitPrice, 'unitPrice'),
    fee: normalizeDecimal(input.fee, 'exact'),
    amount: normalizeDecimal(input.amount, 'exact'),
    currency: input.currency ?? null,
    compatibility: input.compatibility ?? 'compatible',
    compatibilityReason: input.compatibilityReason ?? null,
  }
}

async function assertInstrumentExists(db: Db, instrumentId: string | null): Promise<void> {
  if (!instrumentId) return
  const [instrument] = await db
    .select({ id: marketInstruments.id })
    .from(marketInstruments)
    .where(eq(marketInstruments.id, instrumentId))
  if (!instrument) {
    throw new RejectedCommandError('El instrumento indicado no existe en el catálogo.')
  }
}

async function assertOwnedConnection(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<{ id: string; provider: string }> {
  const [connection] = await db
    .select({ id: integrationConnections.id, provider: integrationConnections.provider })
    .from(integrationConnections)
    .where(
      and(eq(integrationConnections.id, connectionId), eq(integrationConnections.userId, userId)),
    )
  if (!connection) {
    throw new RejectedCommandError('La conexión indicada no existe o no pertenece al usuario.')
  }
  return connection
}

async function listProviderOperationsByUserSql(
  db: Db,
  userId: string,
): Promise<ProviderOperationRow[]> {
  return db.select().from(providerOperations).where(eq(providerOperations.userId, userId))
}

async function listProviderOperationsByConnectionSql(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<ProviderOperationRow[]> {
  return db
    .select()
    .from(providerOperations)
    .where(
      and(eq(providerOperations.userId, userId), eq(providerOperations.connectionId, connectionId)),
    )
}

/**
 * Incompatible records without a Movement. A linked one is not skipped: the
 * person kept its Movement from the reconciliation inbox.
 */
async function listSkippedProviderOperationsSql(
  db: Db,
  userId: string,
  connectionId: string,
): Promise<ProviderOperationRow[]> {
  return db
    .select(getTableColumns(providerOperations))
    .from(providerOperations)
    .leftJoin(movementLinks, eq(movementLinks.providerOperationId, providerOperations.id))
    .where(
      and(
        eq(providerOperations.userId, userId),
        eq(providerOperations.connectionId, connectionId),
        eq(providerOperations.compatibility, 'incompatible'),
        isNull(movementLinks.id),
      ),
    )
}

async function getProviderOperationSql(
  db: Db,
  userId: string,
  id: string,
): Promise<ProviderOperationRow | undefined> {
  const [row] = await db
    .select()
    .from(providerOperations)
    .where(and(eq(providerOperations.id, id), eq(providerOperations.userId, userId)))
  return row
}

async function findProviderOperationByExternalIdSql(
  db: Db,
  userId: string,
  connectionId: string,
  externalId: string,
): Promise<ProviderOperationRow | undefined> {
  const [row] = await db
    .select()
    .from(providerOperations)
    .where(
      and(
        eq(providerOperations.userId, userId),
        eq(providerOperations.connectionId, connectionId),
        eq(providerOperations.externalId, externalId),
      ),
    )
  return row
}

async function createProviderOperationSql(
  db: Db,
  userId: string,
  input: CreateProviderOperationInput,
): Promise<ProviderOperationRow> {
  const connection = await assertOwnedConnection(db, userId, input.connectionId)
  if (connection.provider !== input.provider) {
    throw new RejectedCommandError('El proveedor del registro no coincide con la conexión.')
  }
  const instrumentId = input.instrumentId ?? null
  await assertInstrumentExists(db, instrumentId)
  const now = nowIso()
  const [row] = await db
    .insert(providerOperations)
    .values({
      ...clientIdentity(input.id),
      userId,
      connectionId: connection.id,
      provider: input.provider,
      externalId: input.externalId,
      executedAt: input.executedAt ?? null,
      timeZone: input.timeZone ?? null,
      side: input.side ?? null,
      instrumentId,
      symbol: input.symbol ?? null,
      quantity: normalizeDecimal(input.quantity, 'exact'),
      unitPrice: normalizeDecimal(input.unitPrice, 'unitPrice'),
      fee: normalizeDecimal(input.fee, 'exact'),
      amount: normalizeDecimal(input.amount, 'exact'),
      currency: input.currency ?? null,
      compatibility: input.compatibility ?? 'compatible',
      compatibilityReason: input.compatibilityReason ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function updateProviderOperationSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateProviderOperationInput,
  expectedVersion?: number,
): Promise<ProviderOperationRow | undefined> {
  const existing = await getProviderOperationSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  if (input.instrumentId !== undefined) {
    await assertInstrumentExists(db, input.instrumentId)
  }
  const [row] = await db
    .update(providerOperations)
    .set({
      executedAt: input.executedAt === undefined ? existing.executedAt : input.executedAt,
      timeZone: input.timeZone === undefined ? existing.timeZone : input.timeZone,
      side: input.side === undefined ? existing.side : input.side,
      instrumentId: input.instrumentId === undefined ? existing.instrumentId : input.instrumentId,
      symbol: input.symbol === undefined ? existing.symbol : input.symbol,
      quantity:
        input.quantity === undefined
          ? existing.quantity
          : normalizeDecimal(input.quantity, 'exact'),
      unitPrice:
        input.unitPrice === undefined
          ? existing.unitPrice
          : normalizeDecimal(input.unitPrice, 'unitPrice'),
      fee: input.fee === undefined ? existing.fee : normalizeDecimal(input.fee, 'exact'),
      amount:
        input.amount === undefined ? existing.amount : normalizeDecimal(input.amount, 'exact'),
      currency: input.currency === undefined ? existing.currency : input.currency,
      compatibility:
        input.compatibility === undefined ? existing.compatibility : input.compatibility,
      compatibilityReason:
        input.compatibilityReason === undefined
          ? existing.compatibilityReason
          : input.compatibilityReason,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(providerOperations.id, id),
        eq(providerOperations.userId, userId),
        versionGuard(providerOperations.version, expectedVersion),
      ),
    )
    .returning()
  return row
}

async function removeProviderOperationSql(
  db: Db,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<boolean> {
  const existing = await getProviderOperationSql(db, userId, id)
  if (!existing) {
    return false
  }
  const deleted = await db
    .delete(providerOperations)
    .where(
      and(
        eq(providerOperations.id, id),
        eq(providerOperations.userId, userId),
        versionGuard(providerOperations.version, expectedVersion),
      ),
    )
    .returning({ id: providerOperations.id })
  return deleted.length > 0
}

export type ProviderOperationOutcome = 'created' | 'updated' | 'unchanged'

export interface UpsertProviderOperationResult {
  operation: ProviderOperationRow
  outcome: ProviderOperationOutcome
}

const PROVIDER_OPERATION_FIELDS = [
  'executedAt',
  'timeZone',
  'side',
  'instrumentId',
  'symbol',
  'quantity',
  'unitPrice',
  'fee',
  'amount',
  'currency',
  'compatibility',
  'compatibilityReason',
] as const

/** Core ingestion by `(connection_id, external_id)` for callers already inside a transaction. */
async function upsertProviderOperationCoreSql(
  db: Db,
  userId: string,
  input: CreateProviderOperationInput,
): Promise<UpsertProviderOperationResult> {
  const existing = await findProviderOperationByExternalIdSql(
    db,
    userId,
    input.connectionId,
    input.externalId,
  )
  if (!existing) {
    const operation = await createProviderOperationSql(db, userId, input)
    return { operation, outcome: 'created' }
  }
  if (existing.provider !== input.provider) {
    throw new RejectedCommandError('El proveedor del registro no coincide con la conexión.')
  }
  const next = normalizedOperationFields(input)
  const unchanged = PROVIDER_OPERATION_FIELDS.every(
    (field) => (existing[field] ?? null) === (next[field] ?? null),
  )
  if (unchanged) return { operation: existing, outcome: 'unchanged' }
  const operation = await updateProviderOperationSql(db, userId, existing.id, next)
  if (!operation) {
    throw new RejectedCommandError('El registro externo ya no está disponible.')
  }
  return { operation, outcome: 'updated' }
}

/**
 * Idempotent ingestion by `(connection_id, external_id)`: creates the record,
 * updates it when the provider corrected any canonical field, or leaves it
 * untouched. The whole read-write is one transaction.
 */
async function upsertProviderOperationSql(
  db: Db,
  userId: string,
  input: CreateProviderOperationInput,
): Promise<UpsertProviderOperationResult> {
  return runInTransaction(db, (tx) => upsertProviderOperationCoreSql(tx, userId, input))
}

// -- movement_links -----------------------------------------------------------

export interface CreateMovementLinkInput {
  id?: string
  provider: string
  connectionId: string
  providerOperationId: string
  transactionId: string
  role?: MovementLinkRole
  reason?: string | null
  confidence?: string | null
  linkedAt?: string
}

export interface UpdateMovementLinkInput {
  role?: MovementLinkRole
  reason?: string | null
  confidence?: string | null
  linkedAt?: string
}

async function listMovementLinksByUserSql(db: Db, userId: string): Promise<MovementLinkRow[]> {
  return db.select().from(movementLinks).where(eq(movementLinks.userId, userId))
}

async function getMovementLinkSql(
  db: Db,
  userId: string,
  id: string,
): Promise<MovementLinkRow | undefined> {
  const [row] = await db
    .select()
    .from(movementLinks)
    .where(and(eq(movementLinks.id, id), eq(movementLinks.userId, userId)))
  return row
}

async function getMovementLinkByTransactionIdSql(
  db: Db,
  userId: string,
  transactionId: string,
): Promise<MovementLinkRow | undefined> {
  const [row] = await db
    .select()
    .from(movementLinks)
    .where(and(eq(movementLinks.userId, userId), eq(movementLinks.transactionId, transactionId)))
  return row
}

async function getMovementLinkByProviderOperationIdSql(
  db: Db,
  userId: string,
  providerOperationId: string,
): Promise<MovementLinkRow | undefined> {
  const [row] = await db
    .select()
    .from(movementLinks)
    .where(
      and(
        eq(movementLinks.userId, userId),
        eq(movementLinks.providerOperationId, providerOperationId),
      ),
    )
  return row
}

async function createMovementLinkSql(
  db: Db,
  userId: string,
  input: CreateMovementLinkInput,
): Promise<MovementLinkRow> {
  const operation = await getProviderOperationSql(db, userId, input.providerOperationId)
  if (!operation) {
    throw new RejectedCommandError(
      'El registro externo indicado no existe o no pertenece al usuario.',
    )
  }
  if (operation.provider !== input.provider || operation.connectionId !== input.connectionId) {
    throw new RejectedCommandError(
      'El vínculo no coincide con el proveedor y conexión del registro.',
    )
  }
  const [transaction] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.id, input.transactionId), eq(transactions.userId, userId)))
  if (!transaction) {
    throw new RejectedCommandError('El movimiento indicado no existe o no pertenece al usuario.')
  }
  if (await getMovementLinkByTransactionIdSql(db, userId, input.transactionId)) {
    throw new RejectedCommandError('El movimiento ya tiene un registro externo vinculado.')
  }
  if (await getMovementLinkByProviderOperationIdSql(db, userId, input.providerOperationId)) {
    throw new RejectedCommandError('El registro externo ya está vinculado a un movimiento.')
  }
  const now = nowIso()
  const [row] = await db
    .insert(movementLinks)
    .values({
      ...clientIdentity(input.id),
      userId,
      provider: input.provider,
      connectionId: input.connectionId,
      providerOperationId: input.providerOperationId,
      transactionId: input.transactionId,
      role: input.role ?? 'origin',
      reason: input.reason ?? null,
      confidence: input.confidence ?? null,
      linkedAt: input.linkedAt ?? now,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function updateMovementLinkSql(
  db: Db,
  userId: string,
  id: string,
  input: UpdateMovementLinkInput,
  expectedVersion?: number,
): Promise<MovementLinkRow | undefined> {
  const existing = await getMovementLinkSql(db, userId, id)
  if (!existing) {
    return undefined
  }
  const [row] = await db
    .update(movementLinks)
    .set({
      role: input.role === undefined ? existing.role : input.role,
      reason: input.reason === undefined ? existing.reason : input.reason,
      confidence: input.confidence === undefined ? existing.confidence : input.confidence,
      linkedAt: input.linkedAt === undefined ? existing.linkedAt : input.linkedAt,
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(movementLinks.id, id),
        eq(movementLinks.userId, userId),
        versionGuard(movementLinks.version, expectedVersion),
      ),
    )
    .returning()
  return row
}

async function removeMovementLinkSql(
  db: Db,
  userId: string,
  id: string,
  expectedVersion?: number,
): Promise<boolean> {
  const existing = await getMovementLinkSql(db, userId, id)
  if (!existing) {
    return false
  }
  const deleted = await db
    .delete(movementLinks)
    .where(
      and(
        eq(movementLinks.id, id),
        eq(movementLinks.userId, userId),
        versionGuard(movementLinks.version, expectedVersion),
      ),
    )
    .returning({ id: movementLinks.id })
  return deleted.length > 0
}

export const listConnectionsByUser = lift(listConnectionsByUserSql)
export const getConnection = lift(getConnectionSql)
export const createConnection = lift(createConnectionSql)
export const updateConnection = lift(updateConnectionSql)
export const removeConnection = lift(removeConnectionSql)
export const acquireConnectionLease = lift(acquireConnectionLeaseSql)
export const renewConnectionLease = lift(renewConnectionLeaseSql)
export const releaseConnectionLease = lift(releaseConnectionLeaseSql)
export const finishConnectionRange = lift(finishConnectionRangeSql)
export const recordConnectionFailure = lift(recordConnectionFailureSql)
export const createPreview = lift(createPreviewSql)
export const getPreview = lift(getPreviewSql)
export const reservePreview = lift(reservePreviewSql)
export const removePreviewsByConnection = lift(removePreviewsByConnectionSql)
export const recordIntegrationAudit = lift(recordIntegrationAuditSql)
export const listIntegrationAudit = lift(listIntegrationAuditSql)
export const listProviderOperationsByUser = lift(listProviderOperationsByUserSql)
export const listProviderOperationsByConnection = lift(listProviderOperationsByConnectionSql)
export const listSkippedProviderOperations = lift(listSkippedProviderOperationsSql)
export const getProviderOperation = lift(getProviderOperationSql)
export const findProviderOperationByExternalId = lift(findProviderOperationByExternalIdSql)
export const createProviderOperation = lift(createProviderOperationSql)
export const updateProviderOperation = lift(updateProviderOperationSql)
export const removeProviderOperation = lift(removeProviderOperationSql)
export const upsertProviderOperation = lift(upsertProviderOperationSql)
export const upsertProviderOperationInTransaction = lift(upsertProviderOperationCoreSql)
export const listMovementLinksByUser = lift(listMovementLinksByUserSql)
export const getMovementLink = lift(getMovementLinkSql)
export const getMovementLinkByTransactionId = lift(getMovementLinkByTransactionIdSql)
export const getMovementLinkByProviderOperationId = lift(getMovementLinkByProviderOperationIdSql)
export const createMovementLink = lift(createMovementLinkSql)
export const updateMovementLink = lift(updateMovementLinkSql)
export const removeMovementLink = lift(removeMovementLinkSql)
