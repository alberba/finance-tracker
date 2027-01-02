<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'

import { useMediaQuery } from '../../composables/useMediaQuery'
import { formatDecimalInput } from '../../lib/number'
import { readSum, type Operator, type TypedText } from '../../lib/sum-input'
import { flipSign, typeKey, typeSumKey } from './keypad'
import NeonKeypad from './NeonKeypad.vue'
import NeonOperatorKeys from './NeonOperatorKeys.vue'
import { FRAME_QUERY } from './sheet-drag'
import { operateOn, sumKey } from './sum-typing'

// One figure typed large (DESIGN.md, «Cifra grande»): on the app's keypad on a
// phone, in the figure itself on desktop. What it means goes in the slot, between
// the figure and the keypad. It comes selected, so the first key replaces it.
const props = withDefaults(
  defineProps<{
    text: string
    /** Its accessible name. */
    label: string
    /** The short name over the figure. */
    caption: string
    placeholder?: string
    currency?: string
    decimals?: number
    /** It can be below zero, and the keypad has no sign. */
    signed?: boolean
    /** It can be written as a sum: the keypad gets the operators. */
    sums?: boolean
    invalid?: boolean
    describedBy?: string
  }>(),
  { placeholder: '0', currency: undefined, decimals: 2, describedBy: undefined },
)
const emit = defineEmits<{ input: [text: string]; submit: [] }>()

const desktopFrame = useMediaQuery(FRAME_QUERY)
const input = useTemplateRef<HTMLInputElement>('input')
/** How long the figure is: it shrinks just enough to fit. */
const length = computed(() => Math.max(1, (props.text || props.placeholder).length))

function press(key: string): void {
  const type = props.sums ? typeSumKey : typeKey
  write(type(props.text, key, { ...selection(), decimals: props.decimals }))
}

function selection(): { start: number; end: number } {
  const { selectionStart, selectionEnd } = input.value ?? {}
  const end = selectionEnd ?? props.text.length
  return { start: selectionStart ?? end, end }
}

function write({ text, caret }: TypedText): void {
  emit('input', text)
  void nextTick(() => input.value?.setSelectionRange(caret, caret))
}

function operate(op: Operator): void {
  const typed = operateOn(props.text, op, selection(), props.placeholder)
  if (typed) write(typed)
}

const sum = computed(() => (props.sums ? readSum(props.text) : null))

/** Leaves the result of a sum in its place. */
function settle(): void {
  if (!sum.value || sum.value.problem) return
  const text = formatDecimalInput(sum.value.value)
  write({ text, caret: text.length })
}

/** The same on leaving, without the caret, which would bring the focus back in Safari. */
function leave(): void {
  if (sum.value && !sum.value.problem) emit('input', formatDecimalInput(sum.value.value))
}

function typeSum(event: Event): void {
  if (!props.sums) return
  const key = event as InputEvent
  const typed = sumKey(key, props.placeholder)
  if (key.data !== '=' && !typed) return
  event.preventDefault()
  if (typed) write(typed)
  else settle()
}

function flip(): void {
  if (!sum.value) emit('input', flipSign(props.text))
  else if (!sum.value.problem) emit('input', flipSign(formatDecimalInput(sum.value.value)))
}

function submit(): void {
  if (sum.value) settle()
  else emit('submit')
}
</script>

<template>
  <div class="gap-item grid grid-cols-[minmax(0,1fr)]">
    <div class="py-item @container relative grid justify-items-center text-center">
      <span class="text-muted text-meta font-bold" aria-hidden="true">
        {{ caption }}{{ currency ? ` · ${currency}` : '' }}
      </span>
      <input
        ref="input"
        :value="text"
        :inputmode="desktopFrame ? 'decimal' : 'none'"
        autocomplete="off"
        :placeholder="placeholder"
        :aria-label="label"
        :aria-describedby="describedBy"
        :aria-invalid="invalid || undefined"
        class="figure font-display placeholder:text-faint caret-accent bg-transparent text-center font-semibold tabular-nums"
        :class="invalid ? 'text-loss' : 'text-text'"
        :style="{ '--length': length }"
        data-swap-figure
        @focus="input?.select()"
        @input="emit('input', ($event.target as HTMLInputElement).value)"
        @beforeinput="typeSum"
        @blur="leave"
        @keydown.enter.prevent="submit"
      />
      <div :class="signed ? 'min-h-5' : 'min-h-11'">
        <slot />
      </div>
      <!-- Where the operators leave no room for its line, it goes beside the caption. -->
      <button
        v-if="signed && !desktopFrame"
        type="button"
        class="text-soft outline-accent rounded-pill px-group min-h-11 text-sm font-extrabold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
        :class="
          sums &&
          '[@media(height<740px)]:px-item [@media(height<740px)]:absolute [@media(height<740px)]:end-0 [@media(height<740px)]:top-0'
        "
        @mousedown.prevent
        @click="flip"
      >
        {{ /^[-−]/.test(text) && !sum ? 'Pasar a positivo' : 'En negativo' }}
      </button>
    </div>

    <!-- The figure keeps the focus, and with it the physical keys. -->
    <NeonOperatorKeys
      v-if="sums && !desktopFrame"
      @mousedown.prevent
      @operate="operate"
      @settle="settle"
    />
    <NeonKeypad
      v-if="!desktopFrame"
      :label="`Teclado de ${caption.toLowerCase()}`"
      @mousedown.prevent
      @press="press"
    />
  </div>
</template>

<style scoped>
.figure {
  /* A digit of the display font is 0.72em wide. */
  inline-size: calc((var(--length) + 0.4) * 0.72em);
  max-inline-size: 100%;
  font-size: min(44px, calc(100cqi / ((var(--length) + 0.4) * 0.72)));
  letter-spacing: -0.025em;
  line-height: 56px;
  block-size: 56px;
  outline: none;
}
/* The browser's blue belongs to no theme. */
/* eslint-disable-next-line css/use-baseline -- without it the selection keeps the system's colour. */
.figure::selection {
  background: color-mix(in oklch, var(--color-accent) 35%, transparent);
}
</style>
