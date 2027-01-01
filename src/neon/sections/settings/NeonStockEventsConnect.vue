<script setup lang="ts">
import NeonStockEventsKeyForm from './NeonStockEventsKeyForm.vue'

// Stock Events without a key: what it does and how to connect it. The page of
// Configuración and the setup wizard both show it.
const emit = defineEmits<{ connected: [] }>()

const STEP = 'border-line py-group grid grid-cols-[28px_minmax(0,1fr)] border-t'
const NUMBER = 'font-display text-muted text-[16px] font-semibold'
</script>

<template>
  <div class="gap-card grid max-w-[620px]">
    <p class="text-soft text-[16px] text-pretty">
      Stock Events es una app para seguir tu cartera. Al conectarla, las compras y ventas que
      apuntes aquí se crean también allí.
    </p>
    <ol class="grid">
      <li :class="STEP">
        <span :class="NUMBER" aria-hidden="true">1</span>
        <div class="gap-bond grid">
          <p class="text-row font-bold">Crea una clave en Stock Events</p>
          <p class="text-muted text-note">Settings › Data › API Keys. Hace falta el plan Pro.</p>
        </div>
      </li>
      <li :class="STEP">
        <span :class="NUMBER" aria-hidden="true">2</span>
        <div class="gap-sibling grid">
          <p class="text-row font-bold">Pégala aquí</p>
          <NeonStockEventsKeyForm
            label="Clave de Stock Events"
            action="Conectar"
            @saved="emit('connected')"
          />
        </div>
      </li>
      <li :class="STEP">
        <span :class="NUMBER" aria-hidden="true">3</span>
        <div class="gap-bond grid">
          <p class="text-row font-bold">Elige qué activos se envían</p>
          <p class="text-muted text-note">Y a qué lista de Stock Events va cada uno.</p>
        </div>
      </li>
    </ol>
  </div>
</template>
