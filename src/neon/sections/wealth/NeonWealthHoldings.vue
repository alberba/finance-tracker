<script setup lang="ts">
import type { AccountKind } from '../../../scripts/types'
import type { HoldingGroup } from './view-model'

// «Lo que tienes»: one card per group (cash, investment, debt) with its total
// and its accounts as ledger rows. A row opens that account's detail.
defineProps<{
  groups: HoldingGroup[]
  /** The row whose detail is open, as its `data-wealth-account`. */
  openAccount: string | null
}>()
const emit = defineEmits<{ open: [kind: AccountKind, id: string] }>()
</script>

<template>
  <section
    data-report-block="wealth-holdings"
    aria-label="Lo que tienes"
    class="gap-sibling grid min-w-0"
  >
    <div
      class="gap-card grid min-w-0 grid-cols-1 items-start @min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)]"
    >
      <section
        v-for="group in groups"
        :key="group.kind"
        :aria-label="group.title"
        class="bg-panel border-line rounded-card p-card grid min-w-0 content-start border"
        :data-wealth-group="group.kind"
      >
        <div
          class="gap-x-sibling gap-y-bond pbe-group grid grid-cols-[minmax(0,1fr)_auto] items-center"
        >
          <h3 class="text-[18px] leading-[1.2] font-extrabold">{{ group.title }}</h3>
          <span
            class="font-display text-[20px] leading-[1.2] font-semibold tracking-[-0.02em] whitespace-nowrap tabular-nums"
            >{{ group.total }}</span
          >
          <span v-if="group.note" class="text-muted text-meta col-span-full">{{ group.note }}</span>
        </div>
        <p v-if="!group.rows.length" class="text-muted border-line text-note pbs-group border-t">
          Nada apuntado en este grupo.
        </p>
        <ul v-else>
          <li v-for="row in group.rows" :key="row.id" class="border-line border-t">
            <button
              type="button"
              class="text-text outline-accent hover:bg-panel2/60 gap-x-group py-item grid min-h-13 w-full grid-cols-[minmax(0,1fr)_auto] items-center text-start focus-visible:outline-2 focus-visible:-outline-offset-2"
              :aria-label="`${row.name}: ${row.value}. Ver mes a mes`"
              aria-haspopup="dialog"
              :aria-expanded="openAccount === `${row.kind}:${row.id}`"
              :data-wealth-account="`${row.kind}:${row.id}`"
              @click="emit('open', row.kind, row.id)"
            >
              <span class="gap-bond grid min-w-0">
                <span class="truncate text-[16px] font-bold">{{ row.name }}</span>
                <span v-if="row.note" class="text-muted text-meta truncate">{{ row.note }}</span>
              </span>
              <span
                class="font-display text-end text-[16px] font-semibold whitespace-nowrap tabular-nums"
                :class="row.empty ? 'text-muted' : 'text-text'"
                >{{ row.value }}</span
              >
            </button>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>
