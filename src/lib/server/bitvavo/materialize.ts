/**
 * Bitvavo movement materialization (#661).
 *
 * Temporary provider-specific bridge used through the engine's per-operation
 * hook until the common reconciliation service (#662/#663) replaces it. It
 * writes only through the generic model (provider_operations, movement_links
 * and transactions) and preserves the local fields on corrections and links:
 * description, category, declared, accounting month, account, destination
 * and instrument.
 */

import { Effect } from 'effect'
import Decimal from 'decimal.js'

import { DatabaseError, type Database } from '../../../db/database'
import * as accounts from '../../../db/repositories/accounts'
import * as integrations from '../../../db/repositories/integrations'
import * as market from '../../../db/repositories/market'
import * as transactions from '../../../db/repositories/transactions'
import type {
  IntegrationConnectionRow,
  MovementLinkRow,
  ProviderOperationOutcome,
  ProviderOperationRow,
} from '../../../db/repositories/integrations'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { isInvestmentSide } from '../../../scripts/types'
import { nestOperation, tradeDetailOf } from '../../operation'
import type { IntegrationError as IntegrationErrorType } from '../integrations/errors'
import type {
  ProviderOperationAppliedContext,
  ProviderOperationAppliedHook,
} from '../integrations/engine'
import { recordReadOnlyChange } from '../sync/read-only-changes'
import { recordSyncChange } from '../sync/record-change'
import { localDateTime } from './client'

type MaterializeFailure = IntegrationErrorType | RejectedCommandError | DatabaseError

function settingsTimeZone(connection: IntegrationConnectionRow): string | null {
  const settings = connection.settings
  return settings && typeof settings.timeZone === 'string' ? settings.timeZone : null
}

function signedAmountMinor(operation: ProviderOperationRow): number {
  const amount = new Decimal(operation.amount!)
    .times(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber()
  const signed = amount * (operation.side === 'sell' ? -1 : 1)
  if (!Number.isSafeInteger(signed)) {
    throw new RejectedCommandError('Importe Bitvavo fuera de rango.')
  }
  return signed
}

function publishedTransaction(
  row: transactions.TransactionRow,
  detail: transactions.InvestmentTradeDetailRow,
) {
  if (!isInvestmentSide(detail.side)) {
    throw new RejectedCommandError('Operación Bitvavo incompleta.')
  }
  const nested = nestOperation({
    instrumentId: detail.instrumentId,
    side: detail.side,
    units: detail.units,
    unitPrice: detail.unitPrice,
    fee: detail.fee,
  })
  if (!nested) {
    throw new RejectedCommandError('Operación Bitvavo incompleta.')
  }
  return {
    ...row,
    amount: row.amount,
    tradeDetail: tradeDetailOf(nested, detail.currency),
  }
}

/** The investment account an imported operation lands in, from the generic accounts/movements. */
function resolveDestination(
  userId: string,
  configuredAccountId: string,
  instrumentId: string,
): Effect.Effect<string, IntegrationErrorType | RejectedCommandError | DatabaseError, Database> {
  return Effect.gen(function* () {
    const owned = yield* accounts.listByUser(userId)
    const byId = new Map(owned.map((account) => [account.id, account]))
    const configured = byId.get(configuredAccountId)
    if (configured?.kind === 'investment') return configured.id
    const movements = yield* transactions.listByUser(userId)
    const details = yield* transactions.listTradeDetailsByTransactions(
      userId,
      movements.map((movement) => movement.id),
    )
    const held = movements
      .filter((movement) => {
        const detail = details.get(movement.id)
        return (
          detail?.instrumentId === instrumentId &&
          movement.destinationAccountId != null &&
          byId.get(movement.destinationAccountId)?.kind === 'investment'
        )
      })
      .toSorted((left, right) => right.date.localeCompare(left.date, 'en'))
    if (held[0]?.destinationAccountId) return held[0].destinationAccountId
    const investments = owned.filter(
      (account) => account.kind === 'investment' && !account.isArchived,
    )
    const sameName = investments.find(
      (account) =>
        account.name.trim().toLowerCase() ===
        String(configured?.name ?? '')
          .trim()
          .toLowerCase(),
    )
    if (sameName) return sameName.id
    if (investments.length === 1) return investments[0].id
    return configuredAccountId
  })
}

function resolveInstrumentFallback(
  userId: string,
  symbol: string,
): Effect.Effect<string, IntegrationErrorType | DatabaseError, Database> {
  return Effect.gen(function* () {
    const links = yield* market.listUserInstrumentsByUser(userId)
    const instruments = yield* market.listInstrumentsByIds(links.map((link) => link.instrumentId))
    const wanted = symbol.toUpperCase()
    const matches = instruments.filter(
      (instrument) => instrument.normalizedSymbol === wanted && instrument.market === 'cripto',
    )
    if (matches.length === 1) return matches[0].id
    const catalog = yield* market.findOrCreateInstrument({
      symbol,
      market: 'cripto',
      type: 'crypto',
      currency: 'EUR',
    })
    yield* market.ensureUserInstrument(userId, catalog.id)
    return catalog.id
  })
}

export interface MaterializeBitvavoMovementInput {
  userId: string
  connection: IntegrationConnectionRow
  operation: ProviderOperationRow
  chosenTransactionId: string | null
  link: MovementLinkRow | undefined
  linkCreated: boolean
}

/**
 * Applies one compatible canonical record to its movement: creates the
 * deterministic movement or correction, preserves local fields, ensures the
 * origin link and publishes the transaction sync change. Runs in the caller's
 * transaction so a failure rolls the provider record, link and movement back
 * together.
 */
export function materializeBitvavoMovement(
  input: MaterializeBitvavoMovementInput,
): Effect.Effect<ProviderOperationOutcome | undefined, MaterializeFailure, Database> {
  return Effect.gen(function* () {
    const { userId, connection, operation, chosenTransactionId } = input
    if (operation.compatibility !== 'compatible') return undefined
    if (
      !operation.executedAt ||
      !operation.side ||
      (operation.side !== 'buy' && operation.side !== 'sell') ||
      !operation.symbol ||
      !operation.quantity ||
      !operation.unitPrice ||
      !operation.fee ||
      !operation.amount
    ) {
      return yield* Effect.fail(new RejectedCommandError('Operación Bitvavo incompleta.'))
    }
    const configuredAccountId = connection.accountId
    if (!configuredAccountId) {
      return yield* Effect.fail(
        new RejectedCommandError('La conexión no tiene una cuenta de destino.'),
      )
    }
    const instrumentId =
      operation.instrumentId ?? (yield* resolveInstrumentFallback(userId, operation.symbol))
    const targetId =
      input.link?.transactionId ??
      chosenTransactionId ??
      `bitvavo:${userId}:${operation.externalId}`
    const existing = yield* transactions.get(userId, targetId)
    if (chosenTransactionId && !input.link && !existing) {
      return yield* Effect.fail(
        new RejectedCommandError('El movimiento manual ya no está disponible.'),
      )
    }
    const destinationAccountId =
      existing?.destinationAccountId ??
      (yield* resolveDestination(userId, configuredAccountId, instrumentId))
    const timeZone = operation.timeZone ?? settingsTimeZone(connection)
    if (!timeZone) {
      return yield* Effect.fail(new RejectedCommandError('Operación Bitvavo incompleta.'))
    }
    const instant = Date.parse(operation.executedAt)
    if (!Number.isFinite(instant)) {
      return yield* Effect.fail(new RejectedCommandError('Operación Bitvavo incompleta.'))
    }
    const { date, time } = localDateTime(instant, timeZone)
    const description = `${operation.side === 'buy' ? 'Compra' : 'Venta'} ${operation.quantity} ${operation.symbol}`
    const amountMinor = signedAmountMinor(operation)
    const linksNow = input.link
    const linkWillBeCreated = linksNow === undefined
    const forceUpdate = input.linkCreated || linkWillBeCreated
    const written = yield* transactions.writeProviderMovement(userId, {
      id: targetId,
      accountId: existing?.accountId ?? configuredAccountId,
      destinationAccountId,
      date,
      time,
      amountMinor,
      currency: operation.currency ?? 'EUR',
      defaultDescription: description,
      type: 'investment',
      forceUpdate,
      detail: {
        instrumentId,
        side: operation.side,
        quantity: operation.quantity,
        unitPrice: operation.unitPrice,
        fee: operation.fee,
        currency: operation.currency ?? 'EUR',
      },
    })
    if (!linksNow) {
      const createdLink = yield* integrations.createMovementLink(userId, {
        provider: connection.provider,
        connectionId: connection.id,
        providerOperationId: operation.id,
        transactionId: targetId,
        role: 'origin',
        reason: chosenTransactionId ? 'Resolución en vista previa' : 'Importación automática',
      })
      yield* recordReadOnlyChange(userId, {
        entityType: 'movementLink',
        entityId: createdLink.id,
        changeType: 'create',
        payload: createdLink,
      })
    }
    const newLink = input.linkCreated || linkWillBeCreated
    if (written.outcome !== 'unchanged') {
      yield* recordSyncChange(userId, {
        entityType: 'transaction',
        entityId: written.row.id,
        changeType: 'upsert',
        payload: publishedTransaction(written.row, written.detail),
      })
    }
    if (newLink) return 'created'
    return written.outcome
  })
}

export const bitvavoOperationApplied: ProviderOperationAppliedHook = (
  context: ProviderOperationAppliedContext,
) => {
  if (context.record.compatibility === 'incompatible') return Effect.succeed(undefined)
  return materializeBitvavoMovement({
    userId: context.userId,
    connection: context.connection,
    operation: context.operation,
    chosenTransactionId: context.chosenTransactionId,
    link: context.link,
    linkCreated: context.linkCreated,
  })
}
