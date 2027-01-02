/**
 * Provider-governed movement capabilities derived from its provenance link
 * (#661): relinking the catalog instrument of a linked movement keeps the
 * provider's financial fields intact and publishes the transaction change.
 */

import { Effect } from 'effect'
import { Database, type DatabaseError, transaction } from '../../../db/database'
import * as transactionsRepository from '../../../db/repositories/transactions'
import { RejectedCommandError } from '../../../db/repositories/shared'
import { isInvestmentSide } from '../../../domain/model'
import { nestOperation, tradeDetailOf } from '../../../domain/transactions/operation'
import { recordSyncChange } from '../sync/record-change'

export function linkProviderMovementInstrument(
  userId: string,
  transactionId: string,
  instrumentId: string,
): Effect.Effect<void, DatabaseError | RejectedCommandError, Database> {
  return transaction(
    Effect.gen(function* () {
      const written = yield* transactionsRepository.linkMovementInstrument(
        userId,
        transactionId,
        instrumentId,
      )
      if (!isInvestmentSide(written.detail.side)) {
        return yield* Effect.fail(new RejectedCommandError('Operación ausente.'))
      }
      const nested = nestOperation({
        instrumentId: written.detail.instrumentId,
        side: written.detail.side,
        units: written.detail.units,
        unitPrice: written.detail.unitPrice,
        fee: written.detail.fee,
      })
      if (!nested) {
        return yield* Effect.fail(new RejectedCommandError('Operación ausente.'))
      }
      yield* recordSyncChange(userId, {
        entityType: 'transaction',
        entityId: transactionId,
        changeType: 'upsert',
        payload: {
          ...written.row,
          amount: written.row.amount,
          tradeDetail: tradeDetailOf(nested, written.detail.currency),
        },
      })
    }),
  ).pipe(Effect.mapError((error) => (error instanceof RejectedCommandError ? error : error)))
}
