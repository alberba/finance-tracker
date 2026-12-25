import type { ShallowRef } from 'vue'

import { useToast } from '../../../composables/useToast'
import { hasAmounts } from '../../../domain/settings/amounts'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useSettingsStore } from '../../../stores/settings'

interface CurrencyQuestion {
  ask(currency: string, field: HTMLElement | null): Promise<boolean>
}

/**
 * Changes the base currency for Preferencias and the setup wizard. Amounts are
 * not converted, so with any saved it asks first (`NeonCurrencyChange`).
 */
export function useCurrencyChange(question: Readonly<ShallowRef<CurrencyQuestion | null>>) {
  const financial = useFinancialStateStore()
  const settingsStore = useSettingsStore()
  const { showToast } = useToast()

  /** `field` is where the currency was typed: the focus goes back to it. */
  return async function change(
    currency: string,
    field: HTMLElement | null = null,
  ): Promise<'saved' | 'cancelled' | 'failed'> {
    if (hasAmounts(financial.state)) {
      // The browser's «Atrás» takes the screen away, and the field sends what it had.
      if (!question.value) {
        showToast('No se ha cambiado la moneda.')
        return 'cancelled'
      }
      if (!(await question.value.ask(currency, field))) return 'cancelled'
    }
    return (await settingsStore.saveCurrency(currency)) ? 'saved' : 'failed'
  }
}
