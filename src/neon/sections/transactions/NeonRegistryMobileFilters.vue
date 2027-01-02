<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'

import { categoryNameOf } from '../../../domain/categories/categories'
import { recoverFocus } from '../../../lib/client/focus'
import { formatDayMonth } from '../../../lib/format'
import { useFinancialStateStore } from '../../../stores/financial-state'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import { useBarActionsSlot } from '../../ui/bar-title-slot'
import { swapView } from '../../ui/view-swap'
import { useRegistryFilters } from './registry-filters'
import { amountFilterLabel, type ExtraFilters } from './registry-view-model'

// The registry's filters on the phone: one
// button in the top bar, between «Por confirmar» and search, opens every
// filter in one sheet (type, account, day, amount); what is on shows under the
// month line as chips that take it off. The search is the top bar's own.
// `inBar` puts the button in the bar while the registry is the page in sight.
const props = defineProps<{ inBar: boolean; shownCount: number }>()
const extra = defineModel<ExtraFilters>('extra', { required: true })
const emit = defineEmits<{ clear: [] }>()

const financialStateStore = useFinancialStateStore()
const {
  filters,
  typeOptions,
  type,
  typeLabel,
  accountOptions,
  account,
  accountLabel,
  setType,
  setAccount,
  setExtra,
  clearExtra,
} = useRegistryFilters(extra)
const currency = computed(() => financialStateStore.currency || 'EUR')
const barSlot = useBarActionsSlot()
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const open = ref(false)

const amountActive = computed(() => Boolean(extra.value.min.trim() || extra.value.max.trim()))

interface ActiveFilter {
  key: string
  label: string
  clear: () => Promise<void>
}

const active = computed<ActiveFilter[]>(() => {
  const list: ActiveFilter[] = []
  const search = filters.search.trim()
  if (search)
    list.push({
      key: 'search',
      label: `«${search}»`,
      clear: () => swapView(() => (filters.search = '')),
    })
  if (type.value) list.push({ key: 'type', label: typeLabel.value, clear: () => setType('') })
  if (account.value)
    list.push({ key: 'account', label: accountLabel.value, clear: () => setAccount('') })
  if (extra.value.date)
    list.push({
      key: 'date',
      label: formatDayMonth(extra.value.date),
      clear: () => clearExtra(['date']),
    })
  if (amountActive.value)
    list.push({
      key: 'amount',
      label: amountFilterLabel(extra.value, currency.value),
      clear: () => clearExtra(['min', 'max']),
    })
  if (extra.value.categoryId !== undefined)
    list.push({
      key: 'category',
      label: categoryNameOf(financialStateStore.state.categories, extra.value.categoryId),
      clear: () => clearExtra(['categoryId']),
    })
  if (extra.value.only)
    list.push({
      key: 'only',
      label: extra.value.only.label,
      clear: () => clearExtra(['only']),
    })
  return list
})
async function takeOff(filter: ActiveFilter): Promise<void> {
  await filter.clear()
  recoverFocus()
}
// Neither is set in the sheet, so the button's count leaves them out.
const sheetCount = computed(
  () => active.value.filter(({ key }) => key !== 'search' && key !== 'only').length,
)

const chipClass =
  'border-ctrl-line text-soft outline-accent rounded-pill inline-flex min-h-[38px] items-center gap-item border px-group text-[13px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 aria-pressed:border-sel-border aria-pressed:bg-sel-bg aria-pressed:text-sel-text motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]'
const fieldClass =
  'bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full min-w-0 border px-group text-[16px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted text-label tracking-label font-extrabold uppercase'

/** «Limpiar» leaves with the last filter: the focus goes on to the button beside it. */
function clearAll({ currentTarget }: Event): void {
  ;((currentTarget as HTMLElement).nextElementSibling as HTMLElement).focus()
  emit('clear')
}
</script>

<template>
  <Teleport v-if="barSlot && props.inBar" :to="barSlot">
    <button
      ref="trigger"
      type="button"
      class="text-soft outline-accent relative grid size-[48px] place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
      :aria-label="sheetCount ? `Filtros, ${sheetCount} activos` : 'Filtros'"
      aria-haspopup="dialog"
      :aria-expanded="open"
      data-registry-filter-button
      @click="open = true"
    >
      <svg
        class="size-[24px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M4 6h16M7 12h10M10 18h4" />
      </svg>
      <span
        v-if="sheetCount"
        class="bg-accent text-on-accent rounded-pill inset-e-item inset-bs-item px-bond absolute grid h-[18px] min-w-[18px] place-items-center text-[11px] font-extrabold"
        aria-hidden="true"
        >{{ sheetCount }}</span
      >
    </button>
  </Teleport>

  <div
    v-if="active.length"
    data-report-block="transactions-filters"
    class="gap-item flex flex-wrap"
    aria-label="Filtros activos"
    role="group"
  >
    <button
      v-for="item in active"
      :key="item.key"
      type="button"
      :class="chipClass"
      aria-pressed="true"
      :aria-label="`Quitar filtro: ${item.label}`"
      @click="takeOff(item)"
    >
      <span class="max-w-[16rem] truncate">{{ item.label }}</span>
      <svg
        class="size-3.5 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M18 6 6 18M6 6l12 12" />
      </svg>
    </button>
    <NeonButton v-if="active.length > 1" @click="emit('clear')">Limpiar</NeonButton>
  </div>

  <NeonDetailPanel v-model:open="open" title="Filtros" :return-focus="trigger">
    <div class="gap-group grid">
      <fieldset class="gap-sibling grid">
        <legend :class="[labelClass, 'mbe-sibling']">Tipo</legend>
        <div class="gap-item flex flex-wrap">
          <button
            v-for="option in typeOptions"
            :key="option.value"
            type="button"
            :class="chipClass"
            :aria-pressed="type === option.value"
            @click="setType(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </fieldset>
      <fieldset class="gap-sibling grid">
        <legend :class="[labelClass, 'mbe-sibling']">Cuenta</legend>
        <div class="gap-item flex flex-wrap">
          <button
            v-for="option in accountOptions"
            :key="option.value"
            type="button"
            :class="chipClass"
            :aria-pressed="account === option.value"
            @click="setAccount(option.value)"
          >
            {{ option.label }}
          </button>
        </div>
      </fieldset>
      <label class="gap-sibling grid">
        <span :class="labelClass">Fecha exacta</span>
        <input
          type="date"
          name="txDay"
          :value="extra.date"
          :class="fieldClass"
          @input="setExtra('date', ($event.target as HTMLInputElement).value)"
        />
      </label>
      <fieldset class="gap-sibling grid">
        <legend :class="[labelClass, 'mbe-sibling']">Importe</legend>
        <div class="gap-sibling grid grid-cols-2">
          <label class="text-muted gap-item grid text-[13px] font-bold">
            Mínimo
            <input
              inputmode="decimal"
              name="txMin"
              placeholder="0,00"
              :value="extra.min"
              :class="fieldClass"
              @input="setExtra('min', ($event.target as HTMLInputElement).value)"
            />
          </label>
          <label class="text-muted gap-item grid text-[13px] font-bold">
            Máximo
            <input
              inputmode="decimal"
              name="txMax"
              placeholder="0,00"
              :value="extra.max"
              :class="fieldClass"
              @input="setExtra('max', ($event.target as HTMLInputElement).value)"
            />
          </label>
        </div>
      </fieldset>
    </div>
    <template #footer>
      <NeonButton v-if="sheetCount" @click="clearAll">Limpiar</NeonButton>
      <NeonButton variant="primary" @click="open = false">
        Ver {{ shownCount }} {{ shownCount === 1 ? 'movimiento' : 'movimientos' }}
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
