<script setup lang="ts">
import { computed, reactive, ref, useTemplateRef, watch } from 'vue'

import type { Month } from '../../../lib/month'
import { formatLongDate, formatStamp } from '../../../lib/format'
import { formatDecimalInput, parseDecimal } from '../../../lib/number'
import { categoryNameOf } from '../../../lib/categories'
import { isProviderGoverned } from '../../../domain/transactions/provenance'
import type { Transaction } from '../../../scripts/types'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useMovementsStore } from '../../../stores/movements'
import { MONTH_OPTIONS, nextAccountingMonth } from '../../entry/entry-types'
import NeonEntryDatePicker from '../../entry/NeonEntryDatePicker.vue'
import NeonButton from '../../ui/NeonButton.vue'
import NeonDetailPanel from '../../ui/NeonDetailPanel.vue'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import NeonRuleHistoryPanel from '../settings/NeonRuleHistoryPanel.vue'
import type { AmountTone, MovementDetail } from './registry-view-model'
import { movementProvenanceView } from './registry-view-model'

// The detail of one movement in the shared detail panel: its data, how its
// category stands against the budget and the latest movements with the same
// description (artboard «Movimientos», open row). Provider-governed movements
// keep their financial fields under the provider's control, while local
// metadata (description, category, declared, accounting month) remains
// editable (#664). The recurring provenance links to its occurrence and rule
// and compares planned against executed values.
const props = defineProps<{
  movement: Transaction | null
  detail: MovementDetail | null
}>()

const open = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{ delete: [movement: Transaction] }>()

const movementsStore = useMovementsStore()
const financialStateStore = useFinancialStateStore()
const editing = ref(false)
const historyOpen = ref(false)
const form = reactive({
  amount: '',
  description: '',
  categoryId: '',
  date: '',
  month: 1 as Month,
  declared: false,
})
const datePicker = useTemplateRef<InstanceType<typeof NeonEntryDatePicker>>('datePicker')

const TONE: Record<AmountTone, string> = {
  gain: 'text-gain',
  lilac: 'text-lilac',
  text: 'text-text',
}

const locked = computed(() => isProviderGoverned(props.movement))
const provenance = computed(() =>
  props.movement
    ? movementProvenanceView(props.movement, {
        currency: financialStateStore.currency || 'EUR',
        occurrences: financialStateStore.state.pendingMovements,
        rules: financialStateStore.state.recurringRules,
      })
    : null,
)
const categories = computed(() => {
  const movement = props.movement
  if (!movement) return []
  const ordered = movementsStore.orderedCategories(movement.type)
  return movement.categoryId && !ordered.some((category) => category.id === movement.categoryId)
    ? [
        {
          id: movement.categoryId,
          kind: movement.type,
          name: categoryNameOf(financialStateStore.state.categories, movement.categoryId),
          sortOrder: -1,
        },
        ...ordered,
      ]
    : ordered
})

// Every opening starts in reading mode.
watch([open, () => props.movement?.id], () => {
  editing.value = false
})

function startEdit(): void {
  const movement = props.movement
  if (!movement) return
  form.amount = formatDecimalInput(Math.abs(Number(movement.amount) || 0))
  form.description = movement.description
  form.categoryId = movement.categoryId ?? ''
  form.date = movement.date
  form.month = movement.month
  form.declared = Boolean(movement.declared)
  editing.value = true
}

// A new day carries its own month only when the month was still following it.
function pickDate(date: string): void {
  form.month = nextAccountingMonth(form.date, form.month, date)
  form.date = date
}

function save(): void {
  const movement = props.movement
  if (!movement) return
  if (!locked.value && !datePicker.value?.validate()) return
  const amount = parseDecimal(form.amount)
  const saved = movementsStore.saveEdit(movement.id, {
    date: locked.value ? movement.date : form.date,
    month: form.month,
    accountId: movement.accountId,
    destinationAccountId: movement.destinationAccountId,
    type: movement.type,
    categoryId: form.categoryId || null,
    description: form.description,
    amount: locked.value ? String(movement.amount) : Number.isFinite(amount) ? String(amount) : '',
    declared: form.declared,
  })
  if (saved) editing.value = false
}

const fieldClass =
  'bg-panel border-ctrl-line text-text outline-accent rounded-field min-h-[46px] w-full min-w-0 border px-3.5 font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
const labelClass = 'text-muted grid min-w-0 gap-1.5 text-[13px] font-bold'
</script>

<template>
  <NeonDetailPanel
    v-model:open="open"
    :title="detail?.title ?? ''"
    :kicker="detail?.kicker"
    data-movement-detail
  >
    <template v-if="detail && movement">
      <div
        v-if="provenance"
        class="flex flex-wrap items-center gap-2"
        aria-label="Procedencia"
        data-movement-provenance
      >
        <button
          v-if="provenance.recurring && provenance.ruleId"
          type="button"
          class="bg-panel2 text-soft outline-accent rounded-pill text-meta relative inline-flex min-h-7 items-center px-2.5 font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:after:absolute pointer-coarse:after:-inset-2 pointer-coarse:after:content-['']"
          data-provenance-badge="recurring"
          @click="historyOpen = true"
        >
          Recurrente
        </button>
        <span
          v-else-if="provenance.recurring"
          class="bg-panel2 text-soft rounded-pill text-meta inline-flex min-h-7 items-center px-2.5 font-extrabold"
          data-provenance-badge="recurring"
          >Recurrente</span
        >
        <span
          v-if="provenance.providerName"
          class="bg-panel2 text-soft rounded-pill text-meta inline-flex min-h-7 items-center px-2.5 font-extrabold"
          data-provenance-badge="provider"
          >{{ provenance.providerName }}</span
        >
      </div>

      <form
        v-if="editing"
        id="neon-movement-edit"
        class="grid gap-[18px]"
        novalidate
        @submit.prevent="save"
      >
        <template v-if="locked">
          <p class="text-muted text-note" data-movement-locked-fields>
            Importe, fecha y operación los gobierna
            {{ provenance?.providerName ?? 'la integración' }}. Puedes editar la descripción, la
            categoría, si está declarado y el mes contable.
          </p>
          <dl class="text-note grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt class="text-muted">Importe</dt>
            <dd class="font-display font-semibold tabular-nums">{{ detail.amount }}</dd>
            <dt class="text-muted">Fecha</dt>
            <dd class="font-bold">{{ formatLongDate(movement.date) }}</dd>
          </dl>
        </template>
        <label v-else :class="labelClass">
          Importe
          <input
            v-model="form.amount"
            name="amount"
            inputmode="decimal"
            :class="[fieldClass, 'font-display text-[18px] tabular-nums']"
          />
        </label>
        <label :class="labelClass">
          Descripción
          <input
            v-model="form.description"
            name="description"
            maxlength="140"
            :class="[fieldClass, 'text-[16px]']"
          />
        </label>
        <div class="grid gap-2">
          <span id="neon-movement-category" class="text-muted text-[13px] font-bold"
            >Categoría</span
          >
          <div class="flex flex-wrap gap-2" role="group" aria-labelledby="neon-movement-category">
            <button
              v-for="category in categories"
              :key="category.id"
              type="button"
              :aria-pressed="form.categoryId === category.id"
              class="outline-accent rounded-pill min-h-[38px] border px-3.5 text-[13px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:min-h-11"
              :class="
                form.categoryId === category.id
                  ? 'bg-sel-bg border-sel-border text-sel-text'
                  : 'border-ctrl-line text-soft'
              "
              @click="form.categoryId = category.id"
            >
              {{ category.name }}
            </button>
          </div>
        </div>
        <div class="flex min-h-11 items-center justify-between gap-3">
          <span class="text-[15px] font-bold">Declarado</span>
          <NeonSwitch v-model="form.declared" label="Declarado" />
        </div>
        <NeonEntryDatePicker
          v-if="!locked"
          ref="datePicker"
          v-model:accounting-month="form.month"
          :months="MONTH_OPTIONS"
          :model-value="form.date"
          @update:model-value="pickDate"
        />
        <label v-else :class="labelClass">
          Cuenta en el mes
          <select v-model="form.month" name="month" :class="fieldClass">
            <option v-for="option in MONTH_OPTIONS" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
      </form>

      <template v-else>
        <p
          class="font-display text-[22px] font-semibold tracking-[-0.02em] tabular-nums"
          :class="TONE[detail.tone]"
          data-detail-amount
        >
          {{ detail.amount }}
        </p>
        <dl class="grid text-[14px]">
          <div
            v-for="field in detail.fields"
            :key="field.label"
            class="border-line flex justify-between gap-3 border-t py-[9px]"
          >
            <dt class="text-muted">{{ field.label }}</dt>
            <dd class="text-end font-bold">{{ field.value }}</dd>
          </div>
        </dl>
        <p class="text-muted text-note" data-movement-declared>
          Declarado: <span class="text-soft font-bold">{{ movement.declared ? 'Sí' : 'No' }}</span>
        </p>
        <div v-if="detail.budget" class="border-line grid gap-2 border-t pbs-[9px]">
          <div class="flex items-baseline justify-between gap-3 text-[14px]">
            <span class="font-extrabold">{{ detail.budget.title }}</span>
            <span class="text-soft whitespace-nowrap">
              <span class="font-display font-semibold tabular-nums">{{ detail.budget.spent }}</span>
              de
              <span class="font-display font-semibold tabular-nums">{{
                detail.budget.planned
              }}</span>
            </span>
          </div>
          <div class="bg-line rounded-pill h-1.5 overflow-hidden" aria-hidden="true">
            <span
              class="rounded-pill block h-full"
              :class="detail.budget.over ? 'bg-loss' : 'bg-neutral-bar'"
              :style="{ width: `${detail.budget.width}%` }"
            ></span>
          </div>
        </div>
        <div v-if="detail.same.length" class="border-line grid gap-0.5 border-t pbs-[9px]">
          <h3 class="mbe-1 text-[14px] font-extrabold">{{ detail.sameTitle }}</h3>
          <div
            v-for="item in detail.same"
            :key="item.label + item.value"
            class="text-soft flex justify-between gap-3 py-[3px] text-[14px] tabular-nums"
          >
            <span>{{ item.label }}</span>
            <span class="font-display font-semibold whitespace-nowrap">{{ item.value }}</span>
          </div>
        </div>

        <section
          v-if="provenance?.recurring"
          class="border-line grid gap-2 border-t pbs-3"
          aria-label="Recurrente"
          data-movement-recurring
        >
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3 class="text-[15px] font-extrabold">Recurrente</h3>
            <span class="text-muted text-note" data-occurrence-rule>{{
              provenance.ruleName ?? 'Regla recurrente'
            }}</span>
          </div>
          <p v-if="provenance.occurrenceDate" class="text-soft text-note">
            Ocurrencia del {{ formatLongDate(provenance.occurrenceDate) }} ·
            <span class="font-bold" data-occurrence-status>{{ provenance.occurrenceStatus }}</span>
          </p>
          <NeonButton
            v-if="provenance.ruleId"
            class="justify-self-start"
            data-movement-rule-history
            @click="historyOpen = true"
          >
            Ver ocurrencia y regla
          </NeonButton>
        </section>

        <section
          v-if="provenance?.comparison.length"
          class="border-line grid gap-2 border-t pbs-3"
          aria-label="Planificado y ejecutado"
          data-provenance-comparison
        >
          <h3 class="text-[15px] font-extrabold">Planificado y ejecutado</h3>
          <dl class="grid gap-1 text-[13px]">
            <div
              v-for="row in provenance.comparison"
              :key="row.label"
              class="grid grid-cols-[minmax(64px,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] items-baseline gap-2"
              :data-comparison-row="row.label"
            >
              <dt class="text-muted font-bold">{{ row.label }}</dt>
              <dd class="text-soft tabular-nums">{{ row.planned }}</dd>
              <dd class="text-text text-end font-bold tabular-nums">{{ row.executed }}</dd>
            </div>
            <div
              class="text-muted grid grid-cols-[minmax(64px,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2 text-[11px] font-extrabold uppercase"
              aria-hidden="true"
            >
              <span />
              <span>Plan</span>
              <span class="text-end">Real</span>
            </div>
          </dl>
        </section>

        <section
          v-if="provenance?.remote"
          class="border-line grid gap-2 border-t pbs-3"
          aria-label="Operación remota"
          data-remote-operation
        >
          <h3 class="text-[15px] font-extrabold">Operación remota</h3>
          <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
            <dt class="text-muted">Proveedor</dt>
            <dd class="text-end font-bold">{{ provenance.providerName }}</dd>
            <template v-if="provenance.remote.externalId">
              <dt class="text-muted">Identificador</dt>
              <dd class="text-end font-mono break-all">{{ provenance.remote.externalId }}</dd>
            </template>
            <template v-if="provenance.remote.side">
              <dt class="text-muted">Lado</dt>
              <dd class="text-end font-bold">{{ provenance.remote.side }}</dd>
            </template>
            <dt class="text-muted">Títulos</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.units }}
            </dd>
            <dt class="text-muted">Precio unitario</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.unitPrice }}
            </dd>
            <dt class="text-muted">Comisión</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.fee }}
            </dd>
            <dt class="text-muted">Total</dt>
            <dd class="font-display text-end font-semibold tabular-nums">
              {{ provenance.remote.total }}
            </dd>
            <template v-if="provenance.remote.reason">
              <dt class="text-muted">Vínculo</dt>
              <dd class="text-end font-bold">{{ provenance.remote.reason }}</dd>
            </template>
            <template v-if="provenance.remote.linkedAt">
              <dt class="text-muted">Vinculado</dt>
              <dd class="text-end font-bold">{{ formatStamp(provenance.remote.linkedAt) }}</dd>
            </template>
          </dl>
        </section>

        <p v-if="locked" class="text-muted text-[14px]" data-movement-locked-hint>
          Los campos financieros los gobierna
          {{ provenance?.providerName ?? 'la integración' }}; descripción, categoría, declarado y
          mes siguen editables.
        </p>
      </template>
    </template>

    <template v-if="movement" #footer>
      <template v-if="editing">
        <NeonButton @click="editing = false">Descartar</NeonButton>
        <NeonButton variant="primary" type="submit" form="neon-movement-edit">Guardar</NeonButton>
      </template>
      <template v-else>
        <NeonButton v-if="!locked" danger class="me-auto" @click="emit('delete', movement)"
          >Eliminar</NeonButton
        >
        <NeonButton @click="startEdit">Editar</NeonButton>
      </template>
    </template>
  </NeonDetailPanel>

  <NeonRuleHistoryPanel
    v-if="provenance?.ruleId"
    v-model:open="historyOpen"
    :rule-id="provenance.ruleId"
  />
</template>
