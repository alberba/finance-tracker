<script setup lang="ts">
import type { ConversionLine } from './view-model'

// How a position priced in another currency reaches its value: the original
// amount and the rate applied, with its date. The rate being late or missing is
// a warning, in the accent like a late quote. It takes a line of its own under
// the figures of the row.
defineProps<{ conversion: ConversionLine }>()
</script>

<template>
  <span class="text-muted text-meta col-span-full font-bold tabular-nums" data-position-conversion>
    {{ conversion.amount }} ·
    <span :class="conversion.warning && 'text-accent-text'" :title="conversion.title">
      {{ conversion.rate }}
    </span>
  </span>
</template>
