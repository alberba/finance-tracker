import type { State } from '../../scripts/types'
import { accountLedgers } from './account-ledger'
import { baseCurrencyOf } from './exchange-rates'
import { closeInBase, type InstrumentCloses } from './month-end-prices'
import { buildAccountPositions, type AccountPosition } from './positions'

// Evolución de cada posición de una cuenta, mes a mes (#563): los títulos a fin
// de mes por el cierre mensual del instrumento. Sin histórico de cotización el
// valor sale del reparto del cierre de la cuenta según lo invertido, el mismo
// que usa `buildAccountPositions` para una posición sin precio; un mes sin tipo
// de cambio, igual.

export interface PositionEvolution {
  instrumentId: string
  symbol: string
  /** Value in the base currency at each close: index 0 the opening point, index n month n. */
  values: number[]
  /**
   * Every month is valued with the instrument's closes and its own rate;
   * otherwise some are a share of the account or use a late rate.
   */
  priced: boolean
}

/**
 * The evolution of every position the account has held up to `throughMonth`.
 *
 * `closes` are the instruments' monthly closes by instrument id. A month
 * without a close or without a rate (or an instrument without history) is
 * valued by the share of the account's value; a month with no units is worth
 * zero. `today` are the account's positions today when the last month is the
 * current one: each line ends at the value the position shows.
 */
export function buildPositionEvolution(
  state: State,
  accountId: string,
  throughMonth: number,
  closes: Record<string, InstrumentCloses>,
  today?: readonly AccountPosition[],
): PositionEvolution[] {
  const baseCurrency = baseCurrencyOf(state)
  const ledgers = accountLedgers(state)
  const evolution = new Map<string, PositionEvolution>()

  for (let month = 0; month <= throughMonth; month++) {
    const unitPrices: Record<string, number> = {}
    for (const [instrumentId, series] of Object.entries(closes)) {
      const price = closeInBase(series, month, baseCurrency)
      if (price !== null) unitPrices[instrumentId] = price
    }
    const current = month === throughMonth ? today : undefined
    const positions =
      current ?? buildAccountPositions(state, month as 0, { unitPrices, accountId, ledgers })
    for (const position of positions) {
      const line = evolution.get(position.instrumentId) ?? {
        instrumentId: position.instrumentId,
        symbol: position.symbol,
        values: Array.from({ length: throughMonth + 1 }, () => 0),
        priced: true,
      }
      evolution.set(position.instrumentId, line)
      line.values[month] = position.value
      const late = current
        ? position.conversion?.rate?.stale
        : closes[position.instrumentId]?.lateRates?.includes(month)
      if (!position.priced || late) line.priced = false
    }
  }
  return [...evolution.values()]
}
