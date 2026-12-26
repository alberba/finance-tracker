<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { keepUntouched } from '../../../lib/changed-fields'
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { withoutCurrency } from '../../../lib/number'
import { useFinancialStateStore } from '../../../stores/financial-state'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import { useFieldError } from '../../ui/field-error'
import { useEntityActions, type EntityKind } from './entity-actions'
import type { PendingDeletion } from './deletion'
import { useFormDraft } from './form-draft'
import { useTickerSuggestions } from './ticker-suggestions'
import type { AssetRow } from './view-model'

// The panel of one account, asset or liability: name, starting balance and, for
// an asset, the ticker it is quoted by. Without a row it creates one, in both
// frames; with a row it edits it, in the mobile one (the desktop table edits in
// place).
const props = defineProps<{
  kind: EntityKind
  row: {
    id: string
    name: string
    openingBalance: number
    /** An asset's quote ticker, and the symbol its movements carry. */
    ticker?: string
    instrumentId?: string | null
    quoted?: string
    symbol?: string
    warning?: string
    link?: AssetRow['link']
  } | null
}>()
const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ ask: [linking: PendingDeletion] }>()

const actions = useEntityActions(props.kind)
const words = actions.words
const financialStateStore = useFinancialStateStore()
const { formatMoney, currencySymbol } = useMoneyFormatter()
const name = ref('')
const balance = ref('')
const symbol = ref('')
const fieldError = useFieldError({ name, balance })
const FORM_ID = `neon-entity-form-${props.kind}`

/** The form a saved row fills. */
const formOf = (row: { name: string; openingBalance: number }) => ({
  name: row.name,
  balance: formatMoney(row.openingBalance),
})

const draft = useFormDraft(() =>
  open.value ? { name: name.value, balance: balance.value, symbol: symbol.value } : null,
)
const { recovered } = draft

// Mounted already open the first time, so it fills in from the start too.
watch(
  open,
  (isOpen) => {
    if (!isOpen) return
    fieldError.clear()
    const saved = props.row ? formOf(props.row) : { name: '', balance: '' }
    const form = draft.open(`${props.kind}-${props.row?.id ?? 'new'}`, {
      ...saved,
      symbol: props.row?.ticker ?? '',
    })
    name.value = form.name
    // What comes back typed may carry the symbol of a currency that is no longer the base one.
    balance.value = form.balance === saved.balance ? form.balance : withoutCurrency(form.balance)
    symbol.value = form.symbol
  },
  { immediate: true },
)

// An asset whose movements carry a symbol but that has none to be quoted by gets a proposal.
const suggestions = useTickerSuggestions(() =>
  props.kind === 'investment' && props.row && !props.row.ticker && props.row.symbol
    ? [props.row.symbol]
    : [],
)
const suggestion = computed(() => (props.row?.symbol ? suggestions.value[props.row.symbol] : ''))

// What the sheet shows is from before linking: it closes with it.
function askLink(link: NonNullable<AssetRow['link']>): void {
  const linking = actions.linking(link)
  if (!linking) return
  const { run } = linking
  emit('ask', {
    ...linking,
    run: () => {
      run?.()
      open.value = false
    },
  })
}

const title = computed(() => (props.row ? words.edit : words.fresh))
const withSymbol = computed(() => props.kind === 'investment')

const saving = ref(false)

/** False when something was not saved. */
async function save(): Promise<boolean> {
  const { row } = props
  if (!row) return actions.add(name.value, balance.value, symbol.value)
  const { instrumentId = null, symbol: quoted = '', ticker = '' } = row
  const current = financialStateStore.accounts.find(({ id }) => id === row.id) ?? row
  const typed = { name: name.value, balance: balance.value }
  const edited = keepUntouched(typed, formOf(row), formOf(current))
  if (!(await actions.save(row, edited.name, edited.balance))) return false
  if (!withSymbol.value || symbol.value.trim() === ticker) return true
  return actions.setTicker(instrumentId, symbol.value, quoted)
}

async function submit(): Promise<void> {
  if (saving.value) return
  const nameProblem = actions.nameProblem(name.value, props.row?.id)
  if (nameProblem) return fieldError.refuse('name', nameProblem)
  // A new one may leave the balance empty: it starts at zero.
  const balanceProblem =
    props.row || withoutCurrency(balance.value) ? actions.balanceProblem(balance.value) : null
  if (balanceProblem) return fieldError.refuse('balance', balanceProblem)
  saving.value = true
  if (await save().finally(() => (saving.value = false))) open.value = false
}

const fieldClass =
  'min-w-0 bg-panel border-ctrl-line text-text outline-accent rounded-field aria-invalid:border-loss min-h-[46px] w-full border px-group text-row font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-item text-meta font-bold'
</script>

<template>
  <NeonDetailPanel v-model:open="open" :title="title" :typed="recovered">
    <form
      :id="FORM_ID"
      class="gap-group frame:gap-card grid grid-cols-[minmax(0,1fr)]"
      autocomplete="off"
      @submit.prevent="submit"
    >
      <div class="gap-item grid">
        <label :class="labelClass">
          Nombre
          <input v-model="name" name="name" v-bind="fieldError.attrs('name')" :class="fieldClass" />
        </label>
        <NeonFieldError v-bind="fieldError.shown('name')" />
      </div>
      <div class="gap-item grid">
        <label :class="labelClass">
          {{ words.amount }} {{ actions.balanceDate(row?.id) }}
          <input
            v-model="balance"
            name="balance"
            inputmode="decimal"
            :placeholder="`0,00 ${currencySymbol}`"
            v-bind="fieldError.attrs('balance')"
            :class="[fieldClass, 'font-display text-end font-semibold']"
          />
        </label>
        <NeonFieldError v-bind="fieldError.shown('balance')" />
      </div>
      <label v-if="withSymbol" :class="labelClass">
        Símbolo de cotización{{ row?.quoted && row.quoted !== row.name ? ` de ${row.quoted}` : '' }}
        <input
          v-model="symbol"
          name="symbol"
          placeholder="VWCE.DE, BTC-EUR o ISIN"
          autocapitalize="characters"
          :class="fieldClass"
        />
        <button
          v-if="suggestion && !symbol.trim()"
          type="button"
          class="text-accent-text outline-accent justify-self-start rounded-xs font-bold underline underline-offset-2 focus-visible:outline-2"
          data-ticker-suggestion
          @click="symbol = suggestion"
        >
          Usar {{ suggestion }}
        </button>
      </label>
      <p v-if="row?.link" class="text-accent-text text-note gap-item flex items-center">
        {{ row.warning }}
        <NeonButton @click="askLink(row.link)">Vincular</NeonButton>
      </p>
    </form>

    <template #footer>
      <NeonButton @click="open = false">Cancelar</NeonButton>
      <NeonButton variant="primary" type="submit" :form="FORM_ID">
        {{ row ? 'Guardar' : 'Añadir' }}
      </NeonButton>
    </template>
  </NeonDetailPanel>
</template>
