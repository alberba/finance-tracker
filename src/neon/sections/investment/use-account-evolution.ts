import { computed, shallowRef, watch, type Ref } from 'vue'

import { baseCurrencyOf } from '../../../domain/investment/exchange-rates'
import {
  buildPositionEvolution,
  type PositionEvolution,
} from '../../../domain/investment/position-evolution'
import type { InstrumentCloses } from '../../../domain/investment/month-end-prices'
import { todayAccountsAt, type InvestmentToday } from '../../../domain/investment/investment-today'
import type { AccountPosition } from '../../../domain/investment/positions'
import { recallSeries, rememberSeries } from '../../../lib/client/market-memory'
import { runClientHttp } from '../../../lib/client/runtime'
import type { Month } from '../../../lib/month'
import type { State } from '../../../scripts/types'
import { quoteSourceKey } from '../../../domain/investment/symbol-matching'
import { fetchInstrumentCloses } from '../../../services/market-api'
import { useSyncStore } from '../../../stores/sync'

const evolutionKey = (accountId: string, year: number, currency: string): string =>
  `${accountId}:${year}:${currency}`

/**
 * The evolution of each position of the open account: its units at each month
 * close by the instrument's monthly close of the year. An instrument whose
 * closes fail to load, or that has none, takes a share of the account's value
 * instead (the domain's rule), so the detail draws without them meanwhile.
 * The closes this device last saw draw at once when it has them all; the
 * provider's follow. Loads the closes once per account, year and base currency,
 * and nothing while no account is open.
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
  const syncStore = useSyncStore()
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
      const { userId } = syncStore
      const instruments = held.flatMap(({ instrumentId }) => {
        const instrument = state.value.instruments.find((item) => item.id === instrumentId)
        if (!instrument) return []
        return [{ instrument, memory: `${quoteSourceKey(instrument)}:${year}:${currency}` }]
      })
      const found: Record<string, InstrumentCloses> = {}
      for (const { instrument, memory } of instruments) {
        const remembered = recallSeries(userId, memory)
        if (remembered) found[instrument.id] = remembered
      }
      if (instruments.length && Object.keys(found).length === instruments.length) {
        loaded.value = { key, closes: { ...found } }
      }
      await Promise.all(
        instruments.map(async ({ instrument, memory }) => {
          try {
            const series = await runClientHttp(fetchInstrumentCloses(instrument, year, currency))
            if (!series.closes.length) return
            found[instrument.id] = series
            rememberSeries(userId, memory, series)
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
