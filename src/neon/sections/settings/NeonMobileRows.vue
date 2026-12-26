<script setup lang="ts" generic="Row extends MobileRow">
import NeonDeleteButton from './NeonDeleteButton.vue'
import { MOBILE_CARD, PRESS, TOTAL_FIGURE } from './table-styles'

// The list of one apartado in the mobile frame (artboard «Configuración ·
// móvil · Pixel 10»): one row per element with its name, a line under it and
// its amount, maybe a bin to remove it and, at the end, the total and the row that
// adds one. A row that can be edited opens it when tapped.
export interface MobileRow {
  id: string
  title: string
  /** Empty when the name says it all. */
  meta: string
  amount?: string
  /** Paints the amount as income. */
  gain?: boolean
  /** Dims a paused row. */
  muted?: boolean
}

defineProps<{
  label: string
  rows: Row[]
  /** «Eliminar Cuenta nómina»; without it the rows carry no bin. */
  deleteLabel?: (row: Row) => string
  /** «Editar Cuenta nómina»; without it the rows are not tappable. */
  editLabel?: (row: Row) => string
  addLabel?: string
  total?: { label: string; value: string; hook: string }
}>()
const emit = defineEmits<{ edit: [row: Row]; remove: [row: Row]; add: [] }>()

const ROW =
  'border-line flex min-h-16 min-w-0 items-center gap-sibling border-t py-item first:border-t-0'
</script>

<template>
  <section :aria-label="label" :class="MOBILE_CARD">
    <ul class="grid min-w-0">
      <li v-for="row in rows" :key="row.id" :class="ROW" :data-settings-row="row.id">
        <component
          :is="editLabel ? 'button' : 'span'"
          :type="editLabel ? 'button' : undefined"
          :aria-label="editLabel?.(row)"
          class="rounded-field gap-x-sibling gap-y-bond flex min-h-11 min-w-0 flex-1 items-center text-start @max-[16rem]:flex-col @max-[16rem]:items-stretch @max-[16rem]:justify-center"
          :class="editLabel ? PRESS : ''"
          @click="editLabel && emit('edit', row)"
        >
          <span class="gap-bond grid min-w-0 flex-1" :class="row.muted ? 'opacity-60' : ''">
            <span
              class="text-row truncate font-bold @max-[16rem]:wrap-anywhere @max-[16rem]:whitespace-normal"
              >{{ row.title }}</span
            >
            <span v-if="row.meta" class="text-muted text-meta truncate">{{ row.meta }}</span>
          </span>
          <span
            v-if="row.amount"
            class="font-display shrink-0 text-[15px] font-semibold whitespace-nowrap tabular-nums @max-[16rem]:text-[13px]"
            :class="row.gain ? 'text-gain' : 'text-text'"
            data-settings-row-amount
          >
            {{ row.amount }}
          </span>
        </component>
        <slot name="trailing" :row="row" />
        <NeonDeleteButton
          v-if="deleteLabel"
          class="@max-[16rem]:size-[44px]!"
          :label="deleteLabel(row)"
          @click="emit('remove', row)"
        />
      </li>
      <li v-if="total" :class="ROW">
        <span class="text-soft min-w-0 flex-1 text-[15px] font-bold">{{ total.label }}</span>
        <span :class="[TOTAL_FIGURE, 'shrink-0']" :data-settings-total="total.hook">
          {{ total.value }}
        </span>
      </li>
      <li v-if="addLabel" class="border-line border-t first:border-t-0">
        <button
          type="button"
          class="text-accent-text rounded-field text-row gap-sibling px-bond flex min-h-16 w-full items-center text-start font-extrabold"
          :class="PRESS"
          @click="emit('add')"
        >
          <svg
            class="size-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          {{ addLabel }}
        </button>
      </li>
    </ul>
  </section>
</template>
