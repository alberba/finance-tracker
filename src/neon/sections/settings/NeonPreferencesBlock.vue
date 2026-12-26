<script setup lang="ts">
import { observeReportOutcome } from '../../../lib/client/report-observations'
import { storeToRefs } from 'pinia'
import { useTemplateRef } from 'vue'

import { useSetup } from '../../../composables/useSetup'
import { useToast } from '../../../composables/useToast'
import { useSettingsStore } from '../../../stores/settings'
import NeonButton from '../../ui/NeonButton.vue'
import { useTour } from '../../onboarding/use-tour'
import NeonCurrencyChange from './NeonCurrencyChange.vue'
import NeonSettingsBlock from './NeonSettingsBlock.vue'
import NeonSettingsField from './NeonSettingsField.vue'
import NeonThemePicker from './NeonThemePicker.vue'
import { useCurrencyChange } from './use-currency-change'
import { parseCurrency, parseYear } from './view-model'

// Preferencias: the theme (one of the four of DESIGN.md, applied at once), the
// working year and the currency every figure is calculated in, saved when the
// user leaves the field; and the guides of the app, to see them again.
const settingsStore = useSettingsStore()
const { showToast } = useToast()
const { viewModel } = storeToRefs(settingsStore)
const setup = useSetup()
const tour = useTour()
const changeCurrency = useCurrencyChange(useTemplateRef('currencyChange'))

const SAVED = 'Configuración general guardada.'

function refused(message: string): string {
  observeReportOutcome('settings', 'settings-rejected', 'preferences')
  return message
}

const yearProblem = (text: string): string | null =>
  parseYear(text) === null ? refused('Entre 2000 y 2100.') : null
const currencyProblem = (text: string): string | null =>
  parseCurrency(text) === null ? refused('Tres letras, como EUR.') : null

function saveYear(text: string): void {
  const year = parseYear(text)
  if (year === null || year === viewModel.value.year) return
  settingsStore.saveYear(year)
  showToast(SAVED)
}

async function saveCurrency(text: string): Promise<boolean> {
  const currency = parseCurrency(text)
  if (currency === null || currency === viewModel.value.currency) return true
  const result = await changeCurrency(currency, document.getElementById('settings-currency'))
  if (result === 'saved') showToast(SAVED)
  return result !== 'failed'
}

const ROW =
  'border-line grid min-h-16 min-w-0 grid-cols-[minmax(0,1fr)_112px] items-center @lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)] gap-x-sibling border-t py-item'
</script>

<template>
  <NeonSettingsBlock id="preferencias" title="Preferencias">
    <div class="grid min-w-0" data-settings-preferences>
      <div class="border-line gap-sibling py-sibling grid min-w-0 border-t">
        <span class="text-[16px] font-bold">Tema</span>
        <NeonThemePicker />
      </div>
      <div :class="ROW">
        <label for="settings-year" class="gap-bond grid">
          <span class="text-[16px] font-bold">Año de trabajo</span>
          <span class="text-muted text-meta">Todos los cálculos usan este año</span>
        </label>
        <NeonSettingsField
          id="settings-year"
          :model-value="String(viewModel.year)"
          draft-key="year"
          label="Año de trabajo"
          kind="value"
          inputmode="numeric"
          :check="yearProblem"
          @commit="saveYear"
        />
      </div>
      <div :class="ROW">
        <label for="settings-currency" class="text-[16px] font-bold">Moneda</label>
        <NeonSettingsField
          id="settings-currency"
          :model-value="viewModel.currency"
          draft-key="currency"
          label="Moneda"
          kind="value"
          maxlength="3"
          :check="currencyProblem"
          :save="saveCurrency"
        />
      </div>
      <div
        class="border-line gap-x-sibling py-item flex min-h-16 min-w-0 flex-wrap items-center justify-between border-t"
      >
        <span class="text-[16px] font-bold">Ayuda</span>
        <span class="-mx-group flex flex-wrap">
          <NeonButton v-if="setup.available.value" @click="setup.reopen">
            Puesta en marcha
          </NeonButton>
          <NeonButton data-tour-replay @click="tour.start">Ver el recorrido</NeonButton>
        </span>
      </div>
    </div>
    <NeonCurrencyChange ref="currencyChange" />
  </NeonSettingsBlock>
</template>
