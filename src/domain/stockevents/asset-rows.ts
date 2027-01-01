import { accountsOfKind } from '../../lib/accounts'
import type { Instrument, State } from '../../scripts/types'
import { INSTRUMENT_TYPE_LABEL } from '../investment/instrument-labels'
import { normalizeSymbol } from '../investment/symbol-matching'
import { unitsHeldOn } from '../investment/unit-shortfall'
import { isTrade } from '../transactions/movement-types'
import { proposeTicker } from './proposed-ticker'
import { isCoin } from './symbol-mapping'

/** An asset of the user's in the page of Stock Events. */
export interface StockEventsAssetRow {
  id: string
  name: string
  /** What tells it apart: its symbol when the name is another, or its kind and market. */
  meta: string
  /** The list it is sent to; null when it is not sent. */
  watchlistId: string | null
  ticker: string
  /** The ticker the app would give it. */
  proposal: string
  /** All of it has been sold. */
  sold: boolean
}

/**
 * The user's assets with where each is sent: the sent ones first, then by name. An instrument has
 * no name of its own: it takes the one of the investment account that holds it and nothing else.
 */
export function stockEventsAssetRows(
  state: Pick<State, 'accounts' | 'instruments' | 'transactions'>,
  configOf: (instrumentId: string) => { watchlistId: string | null; ticker: string } | null,
  today: string,
): StockEventsAssetRow[] {
  const accounts = new Map(accountsOfKind(state.accounts, 'investment').map((a) => [a.id, a.name]))
  const heldIn = new Map<string, Set<string>>()
  const holds = new Map<string, Set<string>>()
  for (const { type, instrumentId, destinationAccountId } of state.transactions) {
    if (!isTrade(type) || !instrumentId || !accounts.has(destinationAccountId ?? '')) continue
    addTo(heldIn, instrumentId, destinationAccountId!)
    addTo(holds, destinationAccountId!, instrumentId)
  }
  const symbols = state.instruments.map(({ symbol }) => normalizeSymbol(symbol))

  return state.instruments
    .flatMap((instrument): StockEventsAssetRow[] => {
      const config = configOf(instrument.id)
      if (!config) return []
      const symbol = normalizeSymbol(instrument.symbol)
      const inAccounts = [...(heldIn.get(instrument.id) ?? [])]
      const [accountId] = inAccounts
      const ownName =
        inAccounts.length === 1 && holds.get(accountId)?.size === 1 ? accounts.get(accountId) : ''
      const repeated = symbols.filter((other) => other === symbol).length > 1
      const named = ownName && normalizeSymbol(ownName) !== symbol
      return [
        {
          id: instrument.id,
          name: named ? ownName : symbol,
          meta: named
            ? [symbol, repeated && marketOf(instrument)].filter(Boolean).join(' · ')
            : kindOf(instrument),
          ...config,
          proposal: proposeTicker(instrument),
          sold:
            inAccounts.length > 0 &&
            inAccounts.every(
              (id) =>
                unitsHeldOn(
                  state.transactions,
                  { accountId: id, instrumentId: instrument.id },
                  today,
                ) === 0,
            ) &&
            state.transactions.some(
              ({ instrumentId, side }) => instrumentId === instrument.id && side === 'sell',
            ),
        },
      ]
    })
    .toSorted(
      (a, b) =>
        Number(b.watchlistId !== null) - Number(a.watchlistId !== null) ||
        a.name.localeCompare(b.name, 'es') ||
        a.meta.localeCompare(b.meta, 'es'),
    )
}

function addTo(groups: Map<string, Set<string>>, key: string, value: string): void {
  groups.set(key, (groups.get(key) ?? new Set()).add(value))
}

const marketOf = (instrument: Instrument): string => (isCoin(instrument) ? '' : instrument.market)

const kindOf = (instrument: Instrument): string =>
  [INSTRUMENT_TYPE_LABEL[instrument.type], marketOf(instrument)].filter(Boolean).join(' · ')
