<script setup lang="ts">
// What is wrong with a field, right under it and only while it is wrong
// (DESIGN.md, Campo). `useFieldError` ties it to the control.
defineProps<{ id: string; message: string }>()
</script>

<template>
  <p v-if="message" :id="id" class="text-loss text-meta font-bold" role="alert">{{ message }}</p>
</template>
