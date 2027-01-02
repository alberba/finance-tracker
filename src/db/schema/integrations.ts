/**
 * Third-party integration credentials and symbol mappings. `ciphertext` is
 * a plain `TEXT` column here — the repository adds the AES-GCM encrypt/decrypt layer
 * on top; this file only declares the shape.
 */

import { sql } from 'drizzle-orm'
import { check, sqliteTable, text, integer, index, uniqueIndex } from 'drizzle-orm/sqlite-core'
import { idColumn, createdAtColumn, updatedAtColumn, versionColumn } from './_helpers'
import { users } from './users'
import { accounts, categories } from './accounts'
import { marketInstruments } from './market'
import { transactions } from './transactions'
import type {
  IntegrationPreview,
  IntegrationSyncStatus,
  MovementLinkRole,
  ProviderOperationCompatibility,
  ProviderOperationSide,
} from '../../domain/integrations/types'

/** A user's credential for an external integration (e.g. "stockevents"). */
export const integrationCredentials = sqliteTable(
  'integration_credentials',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    ciphertext: text('ciphertext').notNull(),
    keyVersion: integer('key_version').notNull().default(1),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('integration_credentials_user_id_idx').on(table.userId),
    uniqueIndex('integration_credentials_user_id_provider_idx').on(table.userId, table.provider),
  ],
)

/**
 * Which Stock Events ticker and list an instrument of the user is sent to. Without `instrumentId`
 * (a row from before it existed and in doubt) the instrument is inferred from the ticker.
 */
export const stockeventsSymbolMappings = sqliteTable(
  'stockevents_symbol_mappings',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    categoryId: text('category_id').references(() => categories.id),
    instrumentId: text('instrument_id').references(() => marketInstruments.id),
    stockeventsSymbol: text('stockevents_symbol').notNull(),
    sync: integer('sync').notNull().default(0),
    watchlistId: text('watchlist_id'),
    hidden: integer('hidden').notNull().default(0),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('stockevents_symbol_mappings_user_id_idx').on(table.userId),
    uniqueIndex('stockevents_symbol_mappings_user_id_symbol_idx').on(
      table.userId,
      table.stockeventsSymbol,
    ),
    uniqueIndex('stockevents_symbol_mappings_user_id_instrument_id_idx')
      .on(table.userId, table.instrumentId)
      .where(sql`${table.instrumentId} IS NOT NULL`),
  ],
)

/**
 * What has been sent, or is to be sent, to Stock Events: one row per movement, whoever sends it.
 * Without a foreign key to the movement: the browser sends it before its command arrives.
 * It never holds the API key nor what Stock Events answers.
 */
export const stockeventsDeliveries = sqliteTable(
  'stockevents_deliveries',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    transactionId: text('transaction_id').notNull(),
    /** The recurring occurrence it fulfils: whoever confirms it, it is sent once. */
    occurrenceId: text('occurrence_id'),
    /** When the provider executed it; null in those the person records in the app. */
    executedAt: text('executed_at'),
    /** What the person chose for this one movement; null follows the setting. */
    toCash: integer('to_cash', { mode: 'boolean' }),
    /** Fixed at the first attempt, even if the movement is later merged into another. */
    idempotencyKey: text('idempotency_key').notNull(),
    /**
     * Units by price of what was sent, less the parts of it imported as other movements. The
     * movement does not tell: an import replaces its figures with those of one part.
     */
    grossMinor: integer('gross_minor'),
    grossCurrency: text('gross_currency'),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'sending' | 'sent' | 'failed'>(),
    attempts: integer('attempts').notNull().default(0),
    /** Epoch ms. While it is being sent, when another process may take it over. */
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error').$type<'unavailable' | 'key-rejected' | 'rejected'>(),
    /** The HTTP status behind `lastError`. */
    lastStatus: integer('last_status'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    uniqueIndex('stockevents_deliveries_user_id_transaction_id_idx').on(
      table.userId,
      table.transactionId,
    ),
    uniqueIndex('stockevents_deliveries_user_id_occurrence_id_idx')
      .on(table.userId, table.occurrenceId)
      .where(sql`${table.occurrenceId} IS NOT NULL`),
    index('stockevents_deliveries_due_idx').on(table.status, table.nextAttemptAt),
    check(
      'stockevents_deliveries_status_check',
      sql`${table.status} in ('pending', 'sending', 'sent', 'failed')`,
    ),
    check(
      'stockevents_deliveries_last_error_check',
      sql`${table.lastError} is null or ${table.lastError} in ('unavailable', 'key-rejected', 'rejected')`,
    ),
  ],
)

/** Per-account Stock Events watchlist for contribution-cash sync. */
export const stockeventsCashMappings = sqliteTable(
  'stockevents_cash_mappings',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    accountId: text('account_id'),
    watchlistId: text('watchlist_id').notNull(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('stockevents_cash_mappings_user_id_idx').on(table.userId),
    uniqueIndex('stockevents_cash_mappings_user_id_account_idx').on(table.userId, table.accountId),
  ],
)

/** Already-synced contribution-cash amounts, to compute deltas without double-send. */
export const stockeventsCashSyncEntries = sqliteTable(
  'stockevents_cash_sync_entries',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    contributionDate: text('contribution_date').notNull(),
    accountId: text('account_id'),
    watchlistId: text('watchlist_id').notNull(),
    syncedAmountMinor: integer('synced_amount_minor').notNull(),
    currency: text('currency').notNull(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('stockevents_cash_sync_entries_user_id_idx').on(table.userId),
    uniqueIndex('stockevents_cash_sync_entries_user_id_date_account_watchlist_idx').on(
      table.userId,
      table.contributionDate,
      table.accountId,
      table.watchlistId,
    ),
  ],
)

/**
 * Generic integration connection (#659): provider is data, never a schema
 * branch. Credentials stay encrypted in `integration_credentials`; this row
 * holds only the local account and generic sync state. Lease columns are
 * internal to the server and are never exposed/exported.
 */
export const integrationConnections = sqliteTable(
  'integration_connections',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    accountId: text('account_id').references(() => accounts.id),
    /** Opaque provider settings already parsed by its adapter; never credentials. */
    settings: text('settings', { mode: 'json' }).$type<Record<string, unknown>>(),
    cursor: text('cursor'),
    lockToken: text('lock_token'),
    lockUntil: integer('lock_until').notNull().default(0),
    lastAttemptAt: text('last_attempt_at'),
    lastAttemptStatus: text('last_attempt_status').$type<IntegrationSyncStatus>(),
    lastError: text('last_error'),
    lastSuccessAt: text('last_success_at'),
    lastCounts: text('last_counts', { mode: 'json' }).$type<Record<string, number>>(),
    needsAttention: integer('needs_attention', { mode: 'boolean' }).notNull().default(false),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('integration_connections_user_id_idx').on(table.userId),
    index('integration_connections_user_id_provider_idx').on(table.userId, table.provider),
    check(
      'integration_connections_last_attempt_status_check',
      sql`${table.lastAttemptStatus} is null or ${table.lastAttemptStatus} in ('success', 'warning', 'failed', 'attention')`,
    ),
  ],
)

/**
 * Saved preview of an integration (#660): identity, connection version,
 * range, snapshot and the canonical resolutions persisted on first confirm.
 * Server-owned state; deleting the connection cascades its previews.
 */
export const integrationPreviews = sqliteTable(
  'integration_previews',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    connectionId: text('connection_id')
      .notNull()
      .references(() => integrationConnections.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    status: text('status')
      .notNull()
      .default('pending')
      .$type<'pending' | 'processing' | 'complete'>(),
    connectionVersion: integer('connection_version').notNull(),
    rangeFrom: integer('range_from').notNull(),
    rangeTo: integer('range_to').notNull(),
    preview: text('preview', { mode: 'json' }).notNull().$type<IntegrationPreview>(),
    resolutions: text('resolutions'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    index('integration_previews_user_id_idx').on(table.userId),
    index('integration_previews_connection_id_idx').on(table.connectionId),
    check(
      'integration_previews_status_check',
      sql`${table.status} in ('pending', 'processing', 'complete')`,
    ),
  ],
)

/**
 * Audit trail of integration actions: provider, action, outcome and sanitized
 * counters/messages. It never stores secrets or remote payloads.
 */
export const integrationAuditEvents = sqliteTable(
  'integration_audit_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    action: text('action').notNull(),
    outcome: text('outcome').notNull(),
    detail: text('detail', { mode: 'json' }).$type<Record<string, string | number | boolean>>(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('integration_audit_events_user_idx').on(table.userId, table.createdAt)],
)

/**
 * Canonical external record (#659): unique per connection and provider
 * external id, with exact normalized decimal TEXT fields. It is server-owned
 * provenance and may exist without a movement (incompatible or in review).
 */
export const providerOperations = sqliteTable(
  'provider_operations',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    connectionId: text('connection_id')
      .notNull()
      .references(() => integrationConnections.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    externalId: text('external_id').notNull(),
    executedAt: text('executed_at'),
    timeZone: text('time_zone'),
    side: text('side').$type<ProviderOperationSide>(),
    instrumentId: text('instrument_id').references(() => marketInstruments.id),
    symbol: text('symbol'),
    quantity: text('quantity'),
    unitPrice: text('unit_price'),
    fee: text('fee'),
    amount: text('amount'),
    currency: text('currency'),
    compatibility: text('compatibility')
      .notNull()
      .default('compatible')
      .$type<ProviderOperationCompatibility>(),
    compatibilityReason: text('compatibility_reason'),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    uniqueIndex('provider_operations_connection_external_id_idx').on(
      table.connectionId,
      table.externalId,
    ),
    index('provider_operations_user_id_idx').on(table.userId),
    index('provider_operations_user_id_compatibility_idx').on(table.userId, table.compatibility),
    check(
      'provider_operations_side_check',
      sql`${table.side} is null or ${table.side} in ('buy', 'sell')`,
    ),
    check(
      'provider_operations_compatibility_check',
      sql`${table.compatibility} in ('compatible', 'incompatible', 'pending_review')`,
    ),
    check(
      'provider_operations_reason_check',
      sql`${table.compatibility} = 'compatible' or (${table.compatibilityReason} is not null and length(trim(${table.compatibilityReason})) > 0)`,
    ),
    check(
      'provider_operations_compatible_fields_check',
      sql`${table.compatibility} <> 'compatible' or (${table.executedAt} is not null and ${table.timeZone} is not null and ${table.side} is not null and ${table.currency} is not null and ${table.quantity} is not null and ${table.unitPrice} is not null and ${table.fee} is not null and ${table.amount} is not null and (${table.instrumentId} is not null or ${table.symbol} is not null))`,
    ),
  ],
)

/**
 * Provenance link between one movement and one external record (1:1). The
 * movement keeps its Operation (ADR 0002); the link states where it came from
 * and whether it is the origin or a mirror. Deleting the movement, connection
 * or external record cascades the link without deleting the other side.
 */
export const movementLinks = sqliteTable(
  'movement_links',
  {
    id: idColumn(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => integrationConnections.id, { onDelete: 'cascade' }),
    providerOperationId: text('provider_operation_id')
      .notNull()
      .references(() => providerOperations.id, { onDelete: 'cascade' }),
    transactionId: text('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    role: text('role').notNull().default('origin').$type<MovementLinkRole>(),
    reason: text('reason'),
    confidence: text('confidence'),
    linkedAt: text('linked_at').notNull(),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
    version: versionColumn(),
  },
  (table) => [
    uniqueIndex('movement_links_transaction_id_unique').on(table.transactionId),
    uniqueIndex('movement_links_provider_operation_id_unique').on(table.providerOperationId),
    index('movement_links_user_id_idx').on(table.userId),
    index('movement_links_connection_id_idx').on(table.connectionId),
    check('movement_links_role_check', sql`${table.role} in ('origin', 'mirror')`),
  ],
)
