<script setup lang="ts">
import { inject } from 'vue'

import { BARE_BLOCK, OPEN_BLOCK } from './settings-layout'

// One apartado of Configuración: its title and its content. On desktop only the
// open one shows. On its own mobile screen the screen already says the title,
// so only the content shows.
defineProps<{
  id: string
  title: string
  /** The apartado a page belongs to: the title goes after a link back to it. */
  parent?: { id: string; label: string }
}>()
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
    :data-report-block="`settings-${id}`"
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
    :data-report-block="`settings-${id}`"
  >
    <div class="text-block-title gap-item flex items-center font-sans font-extrabold">
      <template v-if="parent">
        <a
          :href="`#${parent.id}`"
          class="text-muted outline-accent pointer-fine:hover:text-text rounded-xs focus-visible:outline-2 focus-visible:outline-offset-2"
          >{{ parent.label }}</a
        >
        <svg
          class="text-muted size-[18px]"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M9 6l6 6-6 6" />
        </svg>
      </template>
      <h2 :id="`cfg-${id}-title`" tabindex="-1" class="outline-none">{{ title }}</h2>
    </div>
    <slot />
  </section>
</template>
