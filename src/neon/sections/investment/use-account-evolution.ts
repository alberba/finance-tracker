import { computed, shallowRef, watch, type Ref } from 'vue'

import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import {
  buildPositionEvolution,
  type PositionEvolution,
} from '../../../domain/investment/position-evolution'
import type { InstrumentCloses } from '../../../domain/investment/month-end-prices'
import { todayAccountsAt, type InvestmentToday } from '../../../domain/investment/investment-today'
import type { AccountPosition } from '../../../domain/investment/positions'
import { runClientHttp } from '../../../lib/client/runtime'
import type { Month } from '../../../lib/month'
import type { State } from '../../../scripts/types'
import { fetchInstrumentCloses } from '../../../services/market-api'

const evolutionKey = (accountId: string, year: number, currency: string): string =>
  `${accountId}:${year}:${currency}`

/**
 * The evolution of each position of the open account: its units at each month
 * close by the instrument's monthly close of the year. An instrument whose
 * closes fail to load, or that has none, takes a share of the account's value
 * instead (the domain's rule), so the detail draws without them meanwhile.
 * Loads the closes once per account, year and base currency, and nothing while no account is
 * open.
 */
export function useAccountEvolution(source: {
  state: Ref<State>
  month: Ref<Month>
  /** The open account, or null on the cover. */
  accountId: Ref<string | null>
  positions: Ref<readonly AccountPosition[]>
  today: Ref<InvestmentToday>
}): Ref<PositionEvolution[]> {
  const { state, month, accountId, positions, today } = source
  const loaded = shallowRef<{ key: string; closes: Record<string, InstrumentCloses> } | null>(null)

  watch(
    [
      accountId,
      () => state.value.year,
      () => baseCurrencyOf(state.value),
      () => positions.value.length,
    ],
    async ([id, year, currency]) => {
      if (!id) return
      const key = evolutionKey(id, year, currency)
      if (loaded.value?.key === key) return
      const held = positions.value.filter((position) => position.accountId === id)
      // A direct link can open the detail before the state is in: wait for the positions.
      if (!held.length) return
      const found: Record<string, InstrumentCloses> = {}
      await Promise.all(
        held.map(async ({ instrumentId }) => {
          const instrument = state.value.instruments.find((item) => item.id === instrumentId)
          if (!instrument) return
          try {
            const series = await runClientHttp(fetchInstrumentCloses(instrument, year, currency))
            if (series.closes.length) found[instrumentId] = series
          } catch {
            // No history for this instrument: its line is the account's share.
          }
        }),
      )
      if (
        accountId.value === id &&
        state.value.year === year &&
        baseCurrencyOf(state.value) === currency
      ) {
        loaded.value = { key, closes: found }
      }
    },
    { immediate: true },
  )

  return computed(() => {
    const id = accountId.value
    const { year } = state.value
    if (!id || loaded.value?.key !== evolutionKey(id, year, baseCurrencyOf(state.value))) return []
    return buildPositionEvolution(
      state.value,
      id,
      month.value,
      loaded.value.closes,
      todayAccountsAt(today.value, year, month.value)?.get(id)?.positions,
    )
  })
}
