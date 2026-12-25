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

/** A movement written by hand and the imported one it may be. */
export interface PossibleTwin {
  movementId: string
  importedId: string
}

/** What the app writes when nobody describes a trade: «Compra 0.01 BTC». */
const isAutomatic = (text: string, symbol: string) =>
  text.endsWith(` ${symbol}`) &&
  /^(Compra|Venta) \d[\d.,e-]*$/.test(text.slice(0, -symbol.length - 1))

/** The description «Es la misma» keeps, the person's before an automatic one, and any note it loses. */
export function mergedDescription(
  movement: { description: string | null },
  imported: { description: string | null },
  symbol: string,
): { kept: string; lost: string | null } {
  const notes = [movement, imported]
    .map(({ description }) => description?.trim())
    .filter((text): text is string => !!text && !isAutomatic(text, symbol))
  const [kept, lost = null] = new Set(notes)
  // With no note, the automatic one of the import, which tells the figures that stay.
  return { kept: kept ?? (imported.description || movement.description || ''), lost }
}

/**
 * The movements written by hand that may be one a provider brought: written offline, or before it
 * reached that device, nobody was asked. Each is told once, and not at all if the person answered.
 */
export function possibleTwins(movements: readonly Transaction[]): PossibleTwin[] {
  // Only one of the same day can match, and there may be thousands of both.
  const imported = new Map<string, Transaction[]>()
  for (const movement of movements) {
    if (!isProviderGoverned(movement)) continue
    const sameDay = imported.get(movement.date)
    if (sameDay) sameDay.push(movement)
    else imported.set(movement.date, [movement])
  }
  return movements.flatMap((movement) => {
    if (movement.notImported !== false || movement.provenance) return []
    const twin = importedTwin(imported.get(movement.date) ?? [], movement)
    return twin ? [{ movementId: movement.id, importedId: twin.id }] : []
  })
}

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
