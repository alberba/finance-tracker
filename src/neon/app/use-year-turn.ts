import { storeToRefs } from 'pinia'
import { computed, shallowRef, watch } from 'vue'

import { useToday } from '../../composables/useToday'
import { monthFromDate } from '../../lib/month'
import { useFinancialStateStore } from '../../stores/financial-state'
import { useMovementsStore } from '../../stores/movements'
import { useSettingsStore } from '../../stores/settings'
import { useUiStore } from '../../stores/ui'
import { useNeonBudgetScreens } from '../sections/budget/budget-screens'
import { useNeonWealthScreens } from '../sections/wealth/wealth-screens'

/**
 * With the app open at New Year, the working year moves on to the new one, as a reload would do.
 * Another year chosen in Configuración stays. It waits for what is being written on the year that
 * ends: a month close not saved yet, or «El año» of Presupuesto on screen. Movimientos keeps its
 * own year, with nothing to wait for.
 */
export function useYearTurn(): void {
  const today = useToday()
  const financialStateStore = useFinancialStateStore()
  const settingsStore = useSettingsStore()
  const movementsStore = useMovementsStore()
  const { ui } = useUiStore()
  const { screen } = storeToRefs(useNeonBudgetScreens())
  const { closeDraft } = storeToRefs(useNeonWealthScreens())

  const ending = shallowRef<number | null>(null)
  const writing = computed(
    () => closeDraft.value !== null || (ui.activeSection === 'budget' && screen.value === 'year'),
  )

  watch(
    () => today.value.getFullYear(),
    (current, previous) => {
      ending.value = previous
      if (ui.txYear === previous) movementsStore.setYear(current)
    },
  )
  watch([ending, writing], () => {
    if (ending.value === null || writing.value) return
    if (financialStateStore.year === ending.value) {
      settingsStore.saveYear(today.value.getFullYear())
      ui.snapshotMonth = ui.investmentMonth = monthFromDate(today.value)
    }
    ending.value = null
  })
}
