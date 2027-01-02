/**
 * Sends trades to Stock Events, each movement once.
 *
 * Two ways in: the trades the server imports from a provider are queued in the transaction that
 * creates their movement (`queueImportedTrade`), and those the person records are sent at once by
 * the request of the browser (`sendRecordedTrade`). Both leave one row per movement, and per
 * recurring occurrence, so neither repeats what the other sent. From there on a failure is retried
 * the same way: `deliverTradesOf` after an import, and the automatic pass for all the rest.
 *
 * The HTTP request is never inside a transaction. A process that stops halfway leaves the row
 * reserved until its lease ends, and the next attempt repeats the same `Idempotency-Key`.
 */

import { Effect } from 'effect'

import { DatabaseError, type Database } from '../../db/database'
import * as credentials from '../../db/repositories/integration-credentials'
import * as market from '../../db/repositories/market'
import * as deliveries from '../../db/repositories/stockevents-deliveries'
import type { StockeventsDeliveryRow } from '../../db/repositories/stockevents-deliveries'
import * as symbolMappings from '../../db/repositories/stockevents-symbol-mappings'
import * as transactions from '../../db/repositories/transactions'
import * as userSettings from '../../db/repositories/user-settings'
import type { UserSettingsRow } from '../../db/repositories/user-settings'
import { findSyncedMapping, isCoin, storedMapping } from '../../domain/stockevents/symbol-mapping'
import {
  buildStockEventsTransactionPayload,
  type StockEventsTransactionPayload,
} from '../../domain/stockevents/transaction-payload'
import { DEFAULT_RECONCILIATION_POLICY } from '../../domain/reconciliation'
import { isTrade } from '../../domain/transactions/movement-types'
import type { InstrumentType } from '../../domain/model'
import { exactProduct, toMinorUnits } from '../money'
import { flattenOperation } from '../../domain/transactions/operation'
import type { DataEncryptionEnv, DataEncryptionError } from './crypto/data-encryption'
import { reportBackgroundFailure } from './error-tracking'
import type { Http } from './http'
import {
  createStockEventsTransaction,
  type StockEventsApiError,
  type StockEventsCreatedTransaction,
} from './stockevents'

const PROVIDER = 'stockevents'
const MINUTE = 60_000

/** Longer than an attempt can take: its three requests give up after eight seconds each. */
const LEASE_MS = 10 * MINUTE

/** Waits after each failed attempt; after the last one it is left as failed. */
export const RETRY_DELAYS_MS = [10 * MINUTE, 60 * MINUTE, 240 * MINUTE, 720 * MINUTE]

/** Whether the settings of now still want it sent. */
function isWanted(
  executedAt: string | null,
  settings: UserSettingsRow | undefined,
): settings is UserSettingsRow {
  if (!settings?.stockeventsEnabled) return false
  if (executedAt === null) return true
  const since = settings.stockeventsImportedTrades ? settings.stockeventsImportedSince : null
  return since !== null && Date.parse(executedAt) >= Date.parse(since)
}

/** What Stock Events is told of a movement as it is now; null if it is not to be sent. */
function payloadOf(
  userId: string,
  transactionId: string,
  settings: UserSettingsRow,
  toCash: boolean | null,
): Effect.Effect<StockEventsTransactionPayload | null, DatabaseError, Database> {
  return Effect.gen(function* () {
    const movement = yield* transactions.get(userId, transactionId)
    const detail = yield* transactions.getTradeDetailByTransaction(userId, transactionId)
    if (!movement || !detail || !isTrade(movement.type)) return null
    const followed = yield* market.listUserInstrumentsByUser(userId)
    const instruments = (yield* market.listInstrumentsByIds(
      followed.map((link) => link.instrumentId),
    )).map((row) => ({
      id: row.id,
      symbol: row.symbol,
      market: row.market ?? '',
      type: (row.assetClass ?? 'stock') as InstrumentType,
    }))
    const instrument = instruments.find((item) => item.id === detail.instrumentId)
    if (!instrument) return null
    const mapping = findSyncedMapping(
      {
        enabled: true,
        apiKey: '',
        symbolMappings: (yield* symbolMappings.listByUser(userId)).map((row) =>
          storedMapping({ ...row, sync: row.sync === 1, hidden: row.hidden === 1 }),
        ),
      },
      instruments,
      { symbol: instrument.symbol, instrumentId: instrument.id },
    )
    if (!mapping) return null
    return buildStockEventsTransactionPayload(
      {
        ...flattenOperation(detail),
        type: 'investment',
        date: movement.date,
        time: movement.time ?? undefined,
        symbol: instrument.symbol,
        movementCurrency: movement.currency,
      },
      mapping.watchlistId,
      settings.currency,
      mapping.targetSymbol,
      toCash ?? settings.stockeventsTradesToCash === 1,
      isCoin(instrument),
    )
  })
}

const grossOf = (units: number, price: number, currency: string) => ({
  grossMinor: toMinorUnits(exactProduct(Math.abs(units), price), currency),
  grossCurrency: currency,
})

/**
 * Whether this purchase is one more part of an occurrence that got there whole: the browser sent it
 * on confirming it, and the provider brings it split. It takes its part of what was sent, so that
 * the parts together never hide more than that. Without fees, which the plan may not have.
 */
function wasSentWhole(
  userId: string,
  transactionId: string,
  occurrenceIds: readonly string[],
): Effect.Effect<boolean, DatabaseError, Database> {
  return Effect.gen(function* () {
    const gross = (id: string) =>
      Effect.map(transactions.getTradeDetailByTransaction(userId, id), (detail) =>
        detail ? grossOf(detail.units, detail.unitPrice, detail.currency) : undefined,
      )
    const part = yield* gross(transactionId)
    if (!part) return false
    const tolerance = toMinorUnits(
      DEFAULT_RECONCILIATION_POLICY.manualAmountTolerance,
      part.grossCurrency,
    )
    for (const occurrenceId of occurrenceIds) {
      const whole = yield* deliveries.findByOccurrence(userId, occurrenceId)
      if (whole?.status !== 'sent' || whole.grossMinor === null) continue
      const first = yield* gross(whole.transactionId)
      if (!first || whole.grossCurrency !== part.grossCurrency) continue
      const left = whole.grossMinor - part.grossMinor
      if (left - first.grossMinor < -tolerance) continue
      yield* deliveries.setGross(userId, whole.id, left)
      return true
    }
    return false
  })
}

/**
 * Queues the movement an import has just created, inside its transaction. Nothing is queued if it
 * was executed before this was turned on, if its asset is not sent, or if it is part of a purchase
 * sent whole.
 */
export function queueImportedTrade(
  userId: string,
  trade: { transactionId: string; occurrenceId: string | null; executedAt: string | null },
  /** Those it was proposed for, when the person said that it is another movement. */
  declinedOccurrenceIds: readonly string[] = [],
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.gen(function* () {
    // The browser may have sent it on confirming the occurrence, for a movement this one replaces.
    if (trade.occurrenceId) {
      yield* deliveries.relinkOccurrence(userId, trade.occurrenceId, trade.transactionId)
    }
    if (trade.executedAt === null) return
    const settings = yield* userSettings.get(userId)
    if (!isWanted(trade.executedAt, settings)) return
    if (!(yield* credentials.hasProvider(userId, PROVIDER))) return
    if (!(yield* payloadOf(userId, trade.transactionId, settings, null))) return
    if (yield* wasSentWhole(userId, trade.transactionId, declinedOccurrenceIds)) return
    yield* deliveries.reserve(userId, {
      ...trade,
      toCash: null,
      status: 'pending',
      nextAttemptAt: Date.now(),
    })
  })
}

/** Two movements become one: so do their deliveries, and if one got there the other is not sent. */
export function mergeDeliveries(
  userId: string,
  { removed, kept }: { removed: string; kept: string },
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.gen(function* () {
    const ofRemoved = yield* deliveries.find(userId, removed)
    if (!ofRemoved) return
    const ofKept = yield* deliveries.find(userId, kept)
    const left = (row: StockeventsDeliveryRow) => row.status === 'sent' || row.status === 'sending'
    if (ofKept && (left(ofKept) || !left(ofRemoved))) {
      return yield* deliveries.remove(userId, ofRemoved.id)
    }
    if (ofKept) yield* deliveries.remove(userId, ofKept.id)
    yield* deliveries.relink(userId, ofRemoved.id, kept)
  })
}

/** A movement already imported turns out to fulfil an occurrence, which the browser may have sent. */
export function fulfilDelivery(
  userId: string,
  { transactionId, occurrenceId }: { transactionId: string; occurrenceId: string },
): Effect.Effect<void, DatabaseError, Database> {
  return Effect.gen(function* () {
    const sent = yield* deliveries.findByOccurrence(userId, occurrenceId)
    if (sent && sent.transactionId !== transactionId) {
      yield* mergeDeliveries(userId, { removed: sent.transactionId, kept: transactionId })
    }
    yield* deliveries.setOccurrence(userId, transactionId, occurrenceId)
  })
}

/** A 409 is the same key still being dealt with, unless it is `isAlreadyCreated`. */
const isTemporary = (status: number): boolean =>
  status >= 500 || [408, 409, 425, 429].includes(status)

/**
 * The key was used with another body: it was created there by an attempt whose answer was lost, and
 * the movement or its asset changed afterwards.
 */
const isAlreadyCreated = (error: StockEventsApiError): boolean =>
  error.status === 409 && error.code === 'idempotency_key_conflict'

/** It is not about this trade: the next one would get the same answer. */
const isOutage = (status: number): boolean => [429, 502, 503, 504].includes(status)

const isKeyRefusal = (status: number): boolean => status === 401 || status === 403

/** Notes a failed attempt, and when to try again if it may still get there. */
function settleFailure(
  delivery: StockeventsDeliveryRow,
  status: number | null,
): Effect.Effect<void, DatabaseError, Database> {
  if (status !== null && !isTemporary(status)) {
    return deliveries.settle(delivery, {
      status: 'failed',
      lastError: isKeyRefusal(status) ? 'key-rejected' : 'rejected',
      lastStatus: status,
    })
  }
  const delay = RETRY_DELAYS_MS[delivery.attempts - 1]
  return deliveries.settle(delivery, {
    status: delay === undefined ? 'failed' : 'pending',
    lastError: 'unavailable',
    lastStatus: status,
    ...(delay === undefined ? {} : { nextAttemptAt: Date.now() + delay }),
  })
}

/** One attempt of a reserved delivery, with its outcome noted; null if it was already there. */
function attempt(
  delivery: StockeventsDeliveryRow,
  apiKey: string,
  payload: StockEventsTransactionPayload,
): Effect.Effect<
  StockEventsCreatedTransaction | null,
  StockEventsApiError | DatabaseError,
  Database | Http
> {
  return createStockEventsTransaction(apiKey, payload, delivery.idempotencyKey).pipe(
    Effect.catchIf(isAlreadyCreated, () => Effect.succeed(null)),
    Effect.tapError((error) => settleFailure(delivery, error.status)),
    Effect.tap((created) =>
      deliveries.settle(delivery, {
        status: 'sent',
        lastError: null,
        lastStatus: null,
        // Already there, it has the figures of the attempt that created it.
        ...(created ? grossOf(payload.change, payload.price, payload.priceCurrency) : {}),
      }),
    ),
  )
}

/** Sends a trade the person has just recorded; null if it had already been sent, or is queued. */
export function sendRecordedTrade(
  userId: string,
  apiKey: string,
  payload: StockEventsTransactionPayload,
  movement: { transactionId: string; occurrenceId: string | null },
): Effect.Effect<
  StockEventsCreatedTransaction | null,
  StockEventsApiError | DatabaseError,
  Database | Http
> {
  return Effect.gen(function* () {
    const delivery = yield* deliveries.reserve(userId, {
      ...movement,
      executedAt: null,
      toCash: payload.toCash === true,
      ...grossOf(payload.change, payload.price, payload.priceCurrency),
      status: 'sending',
      nextAttemptAt: Date.now() + LEASE_MS,
    })
    return delivery ? yield* attempt(delivery, apiKey, payload) : null
  })
}

/** Sends everything of a user that is due, one by one. */
export function deliverTradesOf(
  userId: string,
  env: DataEncryptionEnv,
): Effect.Effect<void, DatabaseError | DataEncryptionError, Database | Http> {
  return Effect.gen(function* () {
    const credential = yield* credentials.getByProvider(userId, PROVIDER, env)
    if (!credential || (yield* deliveries.isKeyRejected(userId))) return
    let outage: number | null = null
    for (;;) {
      // Read again each time: the person may pause it, or move an asset, meanwhile.
      const settings = yield* userSettings.get(userId)
      if (!settings?.stockeventsEnabled) return
      const now = Date.now()
      const delivery = yield* deliveries.claimNext(userId, now, now + LEASE_MS)
      if (!delivery) return
      if (!isWanted(delivery.executedAt, settings)) {
        yield* deliveries.discard(delivery)
        continue
      }
      const payload = yield* payloadOf(userId, delivery.transactionId, settings, delivery.toCash)
      if (!payload) {
        const arrived = yield* transactions.get(userId, delivery.transactionId)
        // What the browser sent may be ahead of its own movement, still on its way here.
        if (arrived || delivery.executedAt !== null) yield* deliveries.discard(delivery)
        else yield* settleFailure(delivery, null)
        continue
      }
      if (outage !== null) {
        yield* settleFailure(delivery, outage)
        continue
      }
      const failed: number | null = yield* attempt(delivery, credential.secret, payload).pipe(
        Effect.as(null),
        Effect.catchTag('StockEventsApiError', (error) => Effect.succeed(error.status)),
      )
      if (failed === null) continue
      if (isKeyRefusal(failed)) return
      if (isOutage(failed)) outage = failed
    }
  })
}

/** Sends what is due of every user; the failure of one does not stop the rest. */
export function deliverPendingTrades(
  env: DataEncryptionEnv,
): Effect.Effect<void, DatabaseError, Database | Http> {
  return Effect.gen(function* () {
    for (const userId of yield* deliveries.listUsersWithDue(Date.now())) {
      yield* deliverTradesOf(userId, env).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            reportBackgroundFailure(
              error instanceof DatabaseError ? error.cause : error,
              'stockevents-deliveries',
            ),
          ),
        ),
      )
    }
  })
}

/** How many trades have been tried and are not in Stock Events. */
export function countUndelivered(userId: string): Effect.Effect<number, DatabaseError, Database> {
  return Effect.gen(function* () {
    const settings = yield* userSettings.get(userId)
    const keyRejected = yield* deliveries.isKeyRejected(userId)
    return (yield* deliveries.listUnsent(userId)).filter(
      (row) => isWanted(row.executedAt, settings) && (row.lastError !== null || keyRejected),
    ).length
  })
}

/** «Reintentar»: tries now all that did not get there, and counts what is left. */
export function retryUndelivered(
  userId: string,
  env: DataEncryptionEnv,
): Effect.Effect<number, DatabaseError | DataEncryptionError, Database | Http> {
  return deliveries
    .retry(userId, Date.now())
    .pipe(Effect.andThen(deliverTradesOf(userId, env)), Effect.andThen(countUndelivered(userId)))
}
