<script setup lang="ts">
// Empty state (DESIGN.md, Estado vacío): a block with no
// data. A note in the default slot and, when it applies, a secondary button in
// the `action` slot.
</script>

<template>
  <div
    class="border-line rounded-card gap-sibling p-card grid justify-items-start border border-dashed"
    data-empty-state
  >
    <p class="text-muted text-sm"><slot /></p>
    <slot name="action" />
  </div>
</template>
