<script setup lang="ts">
import { computed, nextTick, ref, useId, useTemplateRef, watch } from 'vue'

import { formatLongDate } from '../../lib/format'
import type { Month } from '../../lib/month'
import { todayISO } from '../../scripts/utils'
import { ENTRY_FIELD_CLASS, ENTRY_LABEL_CLASS } from './entry-types'
import NeonFieldError from '../ui/NeonFieldError.vue'
import NeonEntryPicker from './NeonEntryPicker.vue'

const CALENDAR_ICON = 'M4 6h16v14H4zM4 10h16M8 3v5M16 3v5'

const props = defineProps<{
  /** What the calendar button says to a screen reader about the chosen day. */
  text?: string
  /** A pill that shows the day (`text`); the typed field moves into the calendar panel. */
  chip?: boolean
  /** With `chip`, the pill shows only the calendar icon; the day is read, not shown. */
  iconOnly?: boolean
  /** With them, the form also chooses the accounting month (`v-model:accounting-month`). */
  months?: ReadonlyArray<{ value: Month; label: string }>
}>()
const value = defineModel<string>({ required: true })
const accountingMonth = defineModel<Month>('accountingMonth')
const view = ref(new Date())
const active = ref('')
const typed = ref('')
const invalid = ref(false)
const input = useTemplateRef<HTMLInputElement>('input')
const errorId = useId()

watch(value, setDraft, { immediate: true })
const grid = useTemplateRef<HTMLElement>('grid')

const monthFormat = new Intl.DateTimeFormat('es-ES', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})
const weekdays = ['L', 'M', 'X', 'J', 'V', 'S', 'D']
const year = computed(() => view.value.getUTCFullYear())
const month = computed(() => view.value.getUTCMonth())
const firstColumn = computed(() => ((view.value.getUTCDay() + 6) % 7) + 1)
const days = computed(() =>
  Array.from({ length: dateAt(year.value, month.value + 1, 0).getUTCDate() }, (_, index) =>
    dateAt(year.value, month.value, index + 1)
      .toISOString()
      .slice(0, 10),
  ),
)

function dateAt(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month, day))
}

function showDay(iso: string): void {
  const date = new Date(iso)
  view.value = dateAt(date.getUTCFullYear(), date.getUTCMonth(), 1)
  active.value = iso
}

function reset(): void {
  showDay(value.value || todayISO())
}

function moveMonth(delta: number): void {
  showDay(
    dateAt(year.value, month.value + delta, 1)
      .toISOString()
      .slice(0, 10),
  )
}

function moveDay(event: KeyboardEvent): void {
  if (!(event.target instanceof HTMLElement) || !event.target.hasAttribute('data-day')) return
  const offsets: Record<string, number> = {
    ArrowLeft: -1,
    ArrowRight: 1,
    ArrowUp: -7,
    ArrowDown: 7,
  }
  const offset = offsets[event.key]
  if (offset === undefined) return
  event.preventDefault()
  const day = new Date(active.value)
  const next = dateAt(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + offset)
  showDay(next.toISOString().slice(0, 10))
  void nextTick(() => grid.value?.querySelector<HTMLElement>('[data-picker-focus]')?.focus())
}

function setDraft(iso: string): void {
  typed.value = iso.split('-').reverse().join('/')
  invalid.value = false
}

function applyTyped(): boolean {
  const parts = /^(\d{1,2})\/(\d{1,2})\/([1-9]\d{3})$/.exec(typed.value.trim())
  if (parts) {
    const [, day, month, year] = parts
    const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
    const date = dateAt(Number(year), Number(month) - 1, Number(day))
    if (date.toISOString().slice(0, 10) === iso) {
      setDraft(iso)
      value.value = iso
      return true
    }
  }
  invalid.value = true
  return false
}

function pickDay(iso: string, pick: (value: string) => void): void {
  setDraft(iso)
  pick(iso)
}

function validate(): boolean {
  if (applyTyped()) return true
  // In the pill the typed field is out of sight: what does not parse is dropped.
  if (props.chip) {
    setDraft(value.value)
    return true
  }
  input.value?.focus()
  return false
}

defineExpose({ validate })
</script>

<template>
  <!-- The pill takes its width from its text, so it is no container. -->
  <div :class="!chip && '@container min-w-0'">
    <div
      :class="
        !chip && [
          'gap-x-item gap-y-item grid grid-cols-[minmax(0,1fr)_auto] items-end',
          props.months && '@min-[24rem]:grid-cols-[minmax(0,1fr)_auto_auto]',
        ]
      "
    >
      <label v-if="!chip" :class="ENTRY_LABEL_CLASS">
        Fecha
        <input
          ref="input"
          v-model="typed"
          type="text"
          maxlength="10"
          placeholder="DD/MM/AAAA"
          :aria-invalid="invalid || undefined"
          :aria-describedby="invalid ? errorId : undefined"
          :class="ENTRY_FIELD_CLASS"
          @input="invalid = false"
          @change="applyTyped"
          @keydown.enter.prevent="applyTyped"
        />
      </label>
      <NeonEntryPicker
        v-model="value"
        label="Calendario"
        :compact="!chip || iconOnly"
        :chip="chip"
        :icon="CALENDAR_ICON"
        :text="props.text ?? 'Elegir día'"
        @open="reset"
      >
        <template #default="{ pick }">
          <label v-if="chip" :class="[ENTRY_LABEL_CLASS, 'mbe-item']">
            Fecha
            <input
              ref="input"
              v-model="typed"
              type="text"
              maxlength="10"
              placeholder="DD/MM/AAAA"
              :aria-invalid="invalid || undefined"
              :class="ENTRY_FIELD_CLASS"
              @input="invalid = false"
              @change="applyTyped"
              @keydown.enter.prevent="applyTyped"
            />
          </label>
          <div class="gap-bond flex items-center justify-between">
            <button
              type="button"
              aria-label="Mes anterior"
              class="active:bg-panel2 focus-visible:bg-panel2 focus-visible:text-accent-text grid size-10 shrink-0 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-transparent"
              @click="moveMonth(-1)"
            >
              <svg
                class="size-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m15 6-6 6 6 6" />
              </svg>
            </button>
            <p class="text-[14px] font-extrabold first-letter:uppercase" aria-live="polite">
              {{ monthFormat.format(view) }}
            </p>
            <button
              type="button"
              aria-label="Mes siguiente"
              class="active:bg-panel2 focus-visible:bg-panel2 focus-visible:text-accent-text grid size-10 shrink-0 place-items-center rounded-lg focus-visible:outline-2 focus-visible:outline-transparent"
              @click="moveMonth(1)"
            >
              <svg
                class="size-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
            </button>
          </div>
          <div
            class="text-muted grid grid-cols-7 text-center text-[12px] font-bold"
            aria-hidden="true"
          >
            <span v-for="day in weekdays" :key="day">{{ day }}</span>
          </div>
          <div
            ref="grid"
            role="group"
            :aria-label="monthFormat.format(view)"
            class="gap-bond pbs-bond grid grid-cols-7"
            @keydown="moveDay"
          >
            <button
              v-for="(iso, index) in days"
              :key="iso"
              type="button"
              data-day
              :data-picker-focus="iso === active ? '' : undefined"
              :tabindex="iso === active ? 0 : -1"
              :aria-label="formatLongDate(iso)"
              :aria-pressed="iso === value"
              class="active:bg-panel2 min-h-9 rounded-lg text-[13px] font-bold tabular-nums underline-offset-4 focus-visible:underline focus-visible:outline-2 focus-visible:outline-transparent"
              :class="
                iso === value ? 'bg-sel-bg text-sel-text' : iso === todayISO() && 'text-accent-text'
              "
              :style="index === 0 ? { gridColumnStart: firstColumn } : undefined"
              @click="pickDay(iso, pick)"
            >
              {{ index + 1 }}
            </button>
          </div>
          <label
            v-if="props.months && chip"
            class="border-line text-muted mbs-item gap-sibling pbs-item flex items-center justify-between border-bs text-[13px] font-bold"
          >
            Cuenta en el mes
            <select
              v-model="accountingMonth"
              class="text-text bg-panel border-ctrl-line rounded-field px-sibling min-h-11 border text-[16px] font-bold"
            >
              <option v-for="option in props.months" :key="option.value" :value="option.value">
                {{ option.label }}
              </option>
            </select>
          </label>
        </template>
      </NeonEntryPicker>
      <!-- Beside the date where both fit; below it, on its own row, where not. -->
      <label
        v-if="props.months && !chip"
        class="text-muted gap-sibling @min-[24rem]:gap-item relative col-span-full flex items-center justify-between text-[13px] font-bold @min-[24rem]:col-span-1 @min-[24rem]:grid"
      >
        <span class="@min-[24rem]:sr-only">Cuenta en el mes</span>
        <span class="hidden @min-[24rem]:inline" aria-hidden="true">Mes</span>
        <select
          v-model="accountingMonth"
          class="text-text bg-panel border-ctrl-line rounded-field px-sibling @min-[24rem]:bg-panel2 min-h-11 border text-[16px] font-bold @min-[24rem]:min-h-12 @min-[24rem]:rounded-[16px] @min-[24rem]:border-transparent"
        >
          <option v-for="option in props.months" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
      </label>
      <NeonFieldError
        :id="errorId"
        :message="invalid ? 'Escribe una fecha válida en formato DD/MM/AAAA.' : ''"
        class="col-span-full"
      />
    </div>
  </div>
</template>
