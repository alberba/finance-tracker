<script setup lang="ts">
import { inject } from 'vue'

import { BARE_BLOCK, OPEN_BLOCK } from './settings-layout'

// One apartado of Configuración: its title and its content. On desktop only the
// open one shows. On its own mobile screen the screen already says the title,
// so only the content shows.
defineProps<{ id: string; title: string }>()
const bare = inject(BARE_BLOCK, false)
const open = inject(OPEN_BLOCK, null)
</script>

<template>
  <section
    v-if="bare"
    :id="`cfg-${id}`"
    :aria-label="title"
    class="gap-sibling grid min-w-0"
    :data-settings-part="id"
  >
    <slot />
  </section>
  <section
    v-else
    v-show="!open || open === id"
    :id="`cfg-${id}`"
    :aria-labelledby="`cfg-${id}-title`"
    class="gap-group pbs-group pbe-sibling grid"
    :data-settings-part="id"
  >
    <h2
      :id="`cfg-${id}-title`"
      tabindex="-1"
      class="text-block-title font-sans font-extrabold outline-none"
    >
      {{ title }}
    </h2>
    <slot />
  </section>
</template>
