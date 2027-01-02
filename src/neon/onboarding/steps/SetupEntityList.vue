<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue'

import { useMediaQuery } from '../../../composables/useMediaQuery'
import { useMoneyFormatter } from '../../../composables/useMoneyFormatter'
import { accountsOfKind } from '../../../domain/accounts/accounts'
import { recoverFocus } from '../../../lib/client/focus'
import { withoutCurrency } from '../../../lib/number'
import type { AccountKind } from '../../../domain/model'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useSettingsStore } from '../../../stores/settings'
import { useEntityActions } from '../../sections/settings/entity-actions'
import { useFormDraft } from '../../sections/settings/form-draft'
import NeonFieldError from '../../ui/NeonFieldError.vue'
import NeonFigure from '../../ui/NeonFigure.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import { useFieldError } from '../../ui/field-error'
import { FRAME_QUERY } from '../../ui/sheet-drag'
import { SETUP_HOLD } from '../setup-steps'

// The accounts, or the investments, created in the wizard: one row each, and
// a form to add another. An account also says whether it is liquidity, and an
// investment may carry the symbol that prices it.
const props = defineProps<{ kind: Extract<AccountKind, 'cash' | 'investment'> }>()

const financial = useFinancialStateStore()
const settingsStore = useSettingsStore()
const { words, nameProblem, balanceProblem, add } = useEntityActions(props.kind)
const { formatMoney } = useMoneyFormatter()
const desktopFrame = useMediaQuery(FRAME_QUERY)

const isAccounts = props.kind === 'cash'
const rows = computed(() => accountsOfKind(financial.state.accounts, props.kind))
const liquidity = computed(() => new Set(financial.state.twrLiquidityAccountIds))

const name = ref('')
const balance = ref('')
const symbol = ref('')
const liquid = ref(true)
// What was typed and not added comes back with the step.
const draft = useFormDraft(() => ({
  name: name.value,
  balance: balance.value,
  symbol: symbol.value,
  liquid: liquid.value,
}))
const left = draft.open(`setup-${props.kind}`, { name: '', balance: '', symbol: '', liquid: true })
name.value = left.name
balance.value = left.balance
symbol.value = left.symbol
liquid.value = left.liquid
const fieldError = useFieldError({ name, balance })
const typed = () => [name, balance, symbol].some(({ value }) => value.trim())
// On a phone the form stays folded behind «Añadir» until it is needed.
const formOpen = ref(rows.value.length === 0 || typed())
const showForm = computed(() => desktopFrame.value || formOpen.value)

const nameField = useTemplateRef<HTMLInputElement>('nameField')
const addButton = useTemplateRef<HTMLButtonElement>('addButton')

async function openForm(): Promise<void> {
  formOpen.value = true
  await nextTick()
  nameField.value?.focus()
}

const saving = ref(false)

// «Siguiente» does not leave behind what is typed and not added.
const hold = inject(SETUP_HOLD, null)
if (hold) {
  hold.value = () => {
    if (saving.value) return true
    if (!typed()) return false
    // Narrowing the window may have folded it.
    formOpen.value = true
    const add = isAccounts ? 'Añádela o bórrala' : 'Añádelo o bórralo'
    fieldError.refuse('name', `${add} antes de seguir.`)
    return true
  }
  onBeforeUnmount(() => (hold.value = null))
}

async function submit(): Promise<void> {
  if (saving.value) return
  const wrongName = nameProblem(name.value)
  if (wrongName) return fieldError.refuse('name', wrongName)
  // It may be left empty: it starts at zero.
  const wrongBalance = withoutCurrency(balance.value) ? balanceProblem(balance.value) : null
  if (wrongBalance) return fieldError.refuse('balance', wrongBalance)
  const createdName = name.value.trim()
  saving.value = true
  const added = await add(name.value, balance.value, symbol.value).finally(
    () => (saving.value = false),
  )
  if (!added) return
  const created = rows.value.find((row) => row.name === createdName)
  if (created && isAccounts && liquid.value) void settingsStore.setLiquidity(created.id, true)
  // With no symbol there is no price to close it at: its balance is written by hand.
  if (created && !isAccounts && !symbol.value.trim())
    void settingsStore.setManualClose(created.id, true)
  name.value = ''
  balance.value = ''
  symbol.value = ''
  formOpen.value = false
  await nextTick()
  recoverFocus(addButton.value)
}

const FIELD =
  'border-ctrl-line bg-panel text-text rounded-field aria-invalid:border-loss min-h-[46px] w-full min-w-0 border px-group text-[16px] font-bold placeholder:text-faint placeholder:font-semibold'
const LABEL = 'text-muted text-[13px] font-bold'
</script>

<template>
  <div class="gap-sibling grid">
    <div class="bg-panel border-line rounded-card border">
      <ul
        v-if="rows.length"
        class="frame:px-card divide-line px-group py-bond grid divide-y"
        :aria-label="isAccounts ? 'Cuentas creadas' : 'Inversiones creadas'"
      >
        <li v-for="row in rows" :key="row.id" class="gap-group flex min-h-[68px] items-center">
          <span class="min-w-0 flex-1 truncate text-[16px] font-bold">{{ row.name }}</span>
          <label
            v-if="isAccounts"
            class="text-soft gap-sibling flex items-center text-[14px] font-bold"
          >
            <span class="frame:inline hidden">Liquidez</span>
            <NeonSwitch
              :model-value="liquidity.has(row.id)"
              :label="`${row.name} cuenta como liquidez`"
              @update:model-value="settingsStore.setLiquidity(row.id, $event)"
            />
          </label>
          <NeonFigure
            :value="formatMoney(row.openingBalance)"
            class="frame:min-w-[150px] text-end text-[16px] font-semibold"
          />
        </li>
      </ul>

      <form
        v-if="showForm"
        class="frame:grid-cols-[1.4fr_1fr_auto_auto] frame:px-card gap-group px-group pbs-card pbe-card grid items-end"
        :class="{ 'border-line border-t': rows.length }"
        :aria-label="words.fresh"
        @submit.prevent="submit"
      >
        <label class="gap-item grid">
          <span :class="LABEL">Nombre</span>
          <input
            ref="nameField"
            v-model="name"
            :readonly="saving"
            v-bind="fieldError.attrs('name')"
            :class="FIELD"
            autocomplete="off"
            :placeholder="isAccounts ? 'Por ejemplo, Cuenta nómina' : 'Por ejemplo, Fondo indexado'"
          />
        </label>
        <!-- Under the field; on the desktop, in a row of its own so no column moves. -->
        <NeonFieldError
          v-bind="fieldError.shown('name')"
          class="frame:order-1 frame:col-span-full -mbs-item"
        />
        <label class="gap-item grid">
          <span :class="LABEL">{{ isAccounts ? 'Saldo actual' : 'Valor actual' }}</span>
          <input
            v-model="balance"
            :readonly="saving"
            v-bind="fieldError.attrs('balance')"
            :class="FIELD"
            class="text-end"
            inputmode="decimal"
            autocomplete="off"
            placeholder="0,00"
          />
        </label>
        <NeonFieldError
          v-bind="fieldError.shown('balance')"
          class="frame:order-1 frame:col-span-full -mbs-item"
        />
        <div
          v-if="isAccounts"
          class="text-soft gap-sibling flex min-h-[46px] items-center text-[14px] font-bold"
        >
          <NeonSwitch v-model="liquid" label="La nueva cuenta cuenta como liquidez" />
          <span aria-hidden="true">Liquidez</span>
        </div>
        <label v-else class="gap-item grid">
          <span :class="LABEL">Símbolo (opcional)</span>
          <input
            v-model="symbol"
            :readonly="saving"
            :class="FIELD"
            class="frame:w-[130px] uppercase"
            autocomplete="off"
            placeholder="VWCE"
          />
        </label>
        <button
          type="submit"
          class="border-ctrl-line text-text rounded-pill outline-accent gap-item px-group inline-flex min-h-11 items-center justify-center border text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:active:scale-[0.97]"
        >
          <svg
            viewBox="0 0 24 24"
            class="size-4.5"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          Añadir {{ words.one }}
        </button>
      </form>
    </div>

    <button
      v-if="!showForm"
      ref="addButton"
      type="button"
      class="border-line rounded-card text-text outline-accent gap-sibling px-group flex min-h-15 items-center border border-dashed text-[15px] font-extrabold focus-visible:outline-2"
      @click="openForm"
    >
      <svg
        viewBox="0 0 24 24"
        class="size-5"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path d="M12 5v14M5 12h14" />
      </svg>
      Añadir {{ words.one }}
    </button>
  </div>
</template>
