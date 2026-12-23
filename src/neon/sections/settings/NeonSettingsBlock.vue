<script setup lang="ts">
import { inject } from 'vue'

import { BARE_BLOCK } from './settings-layout'

// One apartado of Configuración: title, a line saying what it is for, and its
// content. The id (`cfg-<id>`) is what the index scrolls to. On its own mobile
// screen the screen already says both, so only the content shows.
defineProps<{ id: string; title: string; description?: string }>()
const bare = inject(BARE_BLOCK, false)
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
    :id="`cfg-${id}`"
    :aria-labelledby="`cfg-${id}-title`"
    class="border-line scroll-mt-card gap-group pbs-region pbe-sibling first:pbs-group grid border-t first:border-t-0"
    :data-settings-part="id"
  >
    <div class="gap-bond grid">
      <h2 :id="`cfg-${id}-title`" class="text-block-title font-sans font-extrabold">
        {{ title }}
      </h2>
      <p v-if="description" class="text-muted text-note">{{ description }}</p>
    </div>
    <slot />
  </section>
</template>
