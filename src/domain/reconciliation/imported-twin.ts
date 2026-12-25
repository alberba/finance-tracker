import type { Transaction } from '../../scripts/types'
import { isProviderGoverned } from '../transactions/provenance'
import { matchesManualMovement } from './matcher'
import { LINK_REASON } from './types'

type Trade = Pick<
  Transaction,
  | 'type'
  | 'accountId'
  | 'date'
  | 'side'
  | 'instrumentId'
  | 'symbol'
  | 'amount'
  | 'fee'
  | 'movementCurrency'
>

const tradeOf = (movement: Trade) => ({
  type: movement.type,
  accountId: movement.accountId,
  date: movement.date,
  side: movement.side ?? null,
  instrumentId: movement.instrumentId ?? null,
  symbol: movement.symbol ?? null,
  currency: movement.movementCurrency ?? null,
  description: null,
})

/**
 * The movement a provider already brought for a trade about to be written by hand. One linked
 * to a movement that was already written by hand has its pair, so it does not count.
 */
export function importedTwin<Movement extends Trade & Pick<Transaction, 'provenance'>>(
  movements: readonly Movement[],
  typed: Trade,
): Movement | null {
  const candidate = { ...tradeOf(typed), amount: typed.amount }
  return (
    movements.find(
      (movement) =>
        isProviderGoverned(movement) &&
        movement.provenance?.reason !== LINK_REASON.explicitMovement &&
        matchesManualMovement(
          {
            ...tradeOf(movement),
            amount: String(movement.amount),
            fee: String(movement.fee ?? 0),
          },
          candidate,
        ),
    ) ?? null
  )
}
