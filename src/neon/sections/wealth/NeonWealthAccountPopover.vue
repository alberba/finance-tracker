<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'

import type { WealthViewModel } from '../../../domain/wealth/view-model'
import { useToday } from '../../../composables/useToday'
import type { Month } from '../../../lib/month'
import type { AccountKind } from '../../../scripts/types'
import NeonRowPopover from '../../ui/NeonRowPopover.vue'
import NeonWealthAccountBody from './NeonWealthAccountBody.vue'
import { accountDetail } from './view-model'

// One account, asset or debt month by month on the desktop, in a popover
// beside its row of «Lo que tienes». The phone shows it in a detail panel.
const props = defineProps<{
  view: WealthViewModel
  target: { kind: AccountKind; id: string } | null
  /** The month it opens on: the cover's. */
  month: Month
}>()

const open = defineModel<boolean>('open', { required: true })

const body = useTemplateRef<InstanceType<typeof NeonWealthAccountBody>>('body')

const picked = ref<Month>(props.month)
watch(
  () => [props.target, props.month] as const,
  () => (picked.value = props.month),
)

const today = useToday()
const detail = computed(() =>
  props.target
    ? accountDetail(props.view, props.target.kind, props.target.id, picked.value, today.value)
    : null,
)
const anchor = computed(() =>
  open.value && props.target
    ? document.querySelector<HTMLElement>(
        `[data-wealth-account="${CSS.escape(`${props.target.kind}:${props.target.id}`)}"]`,
      )
    : null,
)
</script>

<template>
  <NeonRowPopover
    v-if="detail"
    v-model:open="open"
    :title="detail.name"
    :kicker="detail.group"
    :anchor="anchor"
    rows="[data-wealth-account]"
    @opened="body?.focusPicked()"
  >
    <NeonWealthAccountBody ref="body" v-model:picked="picked" :detail="detail" />
  </NeonRowPopover>
</template>
