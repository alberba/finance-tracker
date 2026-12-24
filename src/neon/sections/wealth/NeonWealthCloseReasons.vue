<script setup lang="ts">
import { computed, ref } from 'vue'

import type { CloseReason } from '../../../domain/investment/positions'
import { accountById } from '../../../lib/accounts'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { useSettingsStore } from '../../../stores/settings'
import NeonSwitch from '../../ui/NeonSwitch.vue'
import { hasSolution, useCloseReasonLinks } from './close-reason-links'
import { closeReasonText } from './view-model'

// What an investment left to do in «Cerrar {mes}» lacks, under its row: the
// first thing to solve, linked to where it is solved, and how many more there
// are. The chevron shows the rest and «Llevar a mano», which stops saying it.
const props = defineProps<{
  id: string
  accountId: string
  name: string
  reasons: readonly CloseReason[]
}>()

const financialStateStore = useFinancialStateStore()
const settingsStore = useSettingsStore()
const { solve } = useCloseReasonLinks()

const open = ref(false)
const manual = computed({
  get: () => accountById(financialStateStore.state.accounts, props.accountId)?.manualClose === true,
  set: (value) => void settingsStore.setManualClose(props.accountId, value),
})
const others = computed(() => props.reasons.slice(1))

const LINK =
  'text-text decoration-ctrl-line pointer-fine:hover:decoration-current outline-accent min-h-8 min-w-0 rounded-xs text-start font-bold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:min-h-11'
</script>

<template>
  <div class="text-meta min-w-0" :data-close-reasons="accountId">
    <div class="gap-item flex min-w-0 items-center justify-between">
      <p :id="id" class="text-soft gap-x-item flex min-w-0 flex-wrap items-center">
        <span v-if="manual">La llevas a mano</span>
        <template v-else-if="reasons.length">
          <button
            v-if="hasSolution(reasons[0])"
            type="button"
            :class="LINK"
            @click="solve(accountId, reasons[0], $event)"
          >
            {{ closeReasonText(reasons[0]) }}
          </button>
          <span v-else>{{ closeReasonText(reasons[0]) }}</span>
          <span v-if="others.length" class="text-muted whitespace-nowrap">
            y {{ others.length }} más
          </span>
        </template>
      </p>
      <button
        type="button"
        class="text-muted outline-accent grid size-8 flex-none place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 pointer-coarse:size-11"
        :aria-label="`Opciones de ${name}`"
        :aria-expanded="open"
        :aria-controls="open ? `${id}-more` : undefined"
        @click="open = !open"
      >
        <svg
          class="size-4 motion-safe:transition-transform motion-safe:duration-160"
          :class="open && 'rotate-180'"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
    </div>
    <div v-if="open" :id="`${id}-more`" class="gap-bond pbe-item grid">
      <ul v-if="others.length" class="text-soft gap-bond grid">
        <li v-for="reason in others" :key="closeReasonText(reason)" class="flex items-center">
          <button
            v-if="hasSolution(reason)"
            type="button"
            :class="LINK"
            @click="solve(accountId, reason, $event)"
          >
            {{ closeReasonText(reason) }}
          </button>
          <span v-else>{{ closeReasonText(reason) }}</span>
        </li>
      </ul>
      <div class="gap-sibling flex min-h-11 items-center justify-between">
        <span class="text-soft">Llevar a mano, sin avisos</span>
        <NeonSwitch v-model="manual" :label="`Llevar ${name} a mano`" />
      </div>
    </div>
  </div>
</template>
