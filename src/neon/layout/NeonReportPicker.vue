<script setup lang="ts">
import { onMounted, ref, shallowRef, useTemplateRef } from 'vue'

import type { ReportDiagnostic } from '../../domain/reports/diagnostic'
import { reportBlocks } from '../../domain/reports/report-blocks'
import NeonButton from '../ui/NeonButton.vue'
import NeonReportForm from './NeonReportForm.vue'
import { useBlockPicker } from './use-block-picker'

// «Reportar» (DESIGN.md, Señalar y reportar): the page darkens around the block
// under the pointer; pressing it opens the form beside it. Only the block's fixed
// name goes in the report, and a picture of it if the person adds it: reports are
// public on GitHub.
const props = defineProps<{ capture: () => ReportDiagnostic }>()
const emit = defineEmits<{ close: []; view: [issueNumber: number] }>()

const diagnostic = shallowRef<ReportDiagnostic | null>(null)
const { block, box, chooseScreen, chosenElement } = useBlockPicker(
  () => (diagnostic.value = props.capture()),
  () => emit('close'),
)

const touch = ref(false)
const wholeScreen = useTemplateRef<InstanceType<typeof NeonButton>>('wholeScreen')
onMounted(() => {
  touch.value = window.matchMedia('(hover: none)').matches
  ;(wholeScreen.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true })
})
</script>

<template>
  <div
    v-if="box"
    class="border-accent rounded-card pointer-events-none fixed z-50 border-2 shadow-[0_0_0_200vmax_oklch(0%_0_none/0.45)]"
    :style="{
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    }"
    data-report-highlight
  ></div>

  <div
    v-if="!diagnostic"
    class="bg-panel border-line shadow-float rounded-pill ps-card p-bond gap-bond fixed inset-x-0 inset-bs-[calc(var(--spacing-group)+env(safe-area-inset-top,0px))] z-60 mx-auto flex w-max max-w-[calc(100%-24px)] items-center border"
    role="group"
    aria-label="Elegir qué reportar"
    data-report-tool
  >
    <p class="min-w-0 text-[15px] leading-tight font-bold" role="status">
      {{
        block
          ? reportBlocks[block]
          : touch
            ? 'Toca lo que falla'
            : 'Pulsa lo que falla o mejorarías'
      }}
    </p>
    <NeonButton ref="wholeScreen" @click="chooseScreen">Toda la pantalla</NeonButton>
    <NeonButton @click="emit('close')">Cancelar</NeonButton>
  </div>

  <NeonReportForm
    v-else
    :diagnostic="diagnostic"
    :block="block"
    :beside="box"
    :target="chosenElement"
    @close="emit('close')"
    @view="emit('view', $event)"
  />
</template>
