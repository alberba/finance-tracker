import type { UnitShortfall } from '../../domain/investment/unit-shortfall'
import { formatDecimal, formatLongDate } from '../../lib/format'
import { todayISO } from '../../scripts/utils'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMovementsStore } from '../../stores/movements'

/** «12 de marzo», with its year when it is not this one. */
function dayText(date: string): string {
  const day = formatLongDate(date)
  return date.slice(0, 4) === todayISO().slice(0, 4) ? day.replace(/ de \d{4}$/, '') : day
}

const titles = (units: number) => `${formatDecimal(units)} ${units === 1 ? 'título' : 'títulos'}`

/** «Tienes 6 títulos de VWCE el 12 de marzo.», or how many another sale would lack. */
export function shortfallText({ date, held, missing }: UnitShortfall, symbol: string): string {
  const where = `de ${symbol} el ${dayText(date)}.`
  if (held === null)
    return `${missing === 1 ? 'Faltaría' : 'Faltarían'} ${titles(missing)} ${where}`
  return held ? `Tienes ${titles(held)} ${where}` : `No tienes títulos ${where}`
}

/** What deleting several movements would leave without units, to say it where they are confirmed. */
export function useDeletionNotice(): (ids: readonly string[]) => string {
  const { shortfallWithout } = useMovementsStore()
  const financialStateStore = useFinancialStateStore()
  return (ids) => {
    const shortfall = shortfallWithout(ids)
    const instrument = financialStateStore.instruments.find(
      ({ id }) => id === shortfall?.instrumentId,
    )
    return shortfall && instrument ? shortfallText(shortfall, instrument.symbol) : ''
  }
}
