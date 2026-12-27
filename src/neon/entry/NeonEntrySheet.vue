<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'

import { useEntrySheet } from '../../composables/useEntrySheet'
import { useInvestmentRequirement } from '../../composables/useInvestmentRequirement'
import { useMoneyFormatter } from '../../composables/useMoneyFormatter'
import type { InvestmentSide } from '../../scripts/types'
import { useUiStore } from '../../stores/ui'
import { categoryIcon } from '../ui/category-icons'
import {
  ACCOUNT_ICON,
  ENTRY_FIELD_CLASS,
  ENTRY_LABEL_CLASS,
  ENTRY_TYPES,
  MONTH_OPTIONS,
} from './entry-types'
import { useEntryForm } from './use-entry-form'
import NeonEntryDatePicker from './NeonEntryDatePicker.vue'
import NeonEntryInvestment from './NeonEntryInvestment.vue'
import NeonEntryInvestmentSetup from './NeonEntryInvestmentSetup.vue'
import NeonEntryPicker from './NeonEntryPicker.vue'
import NeonChoiceMenu from '../ui/NeonChoiceMenu.vue'
import { createBackdropDismiss } from '../ui/dialog-backdrop'
import { useDiscardGuard } from '../ui/discard-guard'
import NeonDiscardDialog from '../ui/NeonDiscardDialog.vue'
import { FLICK_WINDOW_MS, releaseVelocity, shouldCloseSheet, TAP_SLOP } from '../ui/sheet-drag'
import NeonFieldError from '../ui/NeonFieldError.vue'
import NeonScrollArea from '../ui/NeonScrollArea.vue'
import { useFieldError } from '../ui/field-error'

// New movements open as a modal on the desktop and fill the screen on a phone.
// Pending movements keep their review sheet, including the investment operation
// that can be changed before confirming. Form state, the amount calculator,
// adaptation and save dispatch live in `useEntryForm`; this component owns
// presentation only (dialog lifecycle, morph/drag, figure measuring, key
// plumbing) and wires the DOM-bound inputs through its hooks.
const EXIT_MS = 200

const { open, pending, investmentPreset, closeEntrySheet, takeReturnFocus, takeFocusFallback } =
  useEntrySheet()
const { formatMoney } = useMoneyFormatter()
const uiStore = useUiStore()

const dialog = useTemplateRef<HTMLDialogElement>('dialog')
const guard = useDiscardGuard(
  dialog,
  closeEntrySheet,
  // The keypad and the physical keys write the amount without going through its field.
  () => full.value && Boolean(form.amount || calcTerms.value.length),
)
const { asking } = guard
const backdrop = createBackdropDismiss(() => dialog.value, guard.dismiss)
const scrollBox = useTemplateRef('scrollBox')
const scrollArea = computed(() => scrollBox.value?.scroller)
const grip = useTemplateRef<HTMLElement>('grip')
const dock = useTemplateRef<HTMLElement>('dock')
const dockSave = useTemplateRef<HTMLElement>('dockSave')
const amountInput = useTemplateRef<HTMLInputElement>('amountInput')
const datePicker = useTemplateRef<InstanceType<typeof NeonEntryDatePicker>>('datePicker')

// A new movement started from Inversión, or on an operation already filled in,
// can only be an investment: the sheet opens on it with no type selector. Set each time the sheet opens.
const fromInvestment = ref(false)
// An investment is always an operation (instrument, titles and price, #622/#654): choosing «Inversión»
// in a new movement brings its form too, with the type selector still there to change one's mind.
const investmentOnly = computed(() => fromInvestment.value || (!editing.value && isTradeType.value))
const investmentForm = useTemplateRef<InstanceType<typeof NeonEntryInvestment>>('investmentForm')
const operationSide = computed<InvestmentSide>(() => investmentForm.value?.side ?? 'buy')
const OPERATION_TITLE: Record<InvestmentSide, string> = {
  buy: 'Comprar',
  sell: 'Vender',
  opening: 'Apertura de',
}
const OPERATION_SAVE: Record<InvestmentSide, string> = {
  buy: 'Guardar compra',
  sell: 'Guardar venta',
  opening: 'Guardar apertura',
}
// While an account or a category is missing, the sheet asks for it instead of
// showing the operation. Decided on opening or on choosing «Inversión»: once the
// operation's fields show, nothing that arrives by sync takes them, and what was
// typed, away.
const { missing: investmentMissing } = useInvestmentRequirement()
const investmentSetup = ref(false)
const setupForm = useTemplateRef<InstanceType<typeof NeonEntryInvestmentSetup>>('setupForm')
watch(
  () => investmentMissing.value.length === 0 && !setupForm.value?.creating,
  (ready) => {
    if (!ready || !investmentSetup.value) return
    investmentSetup.value = false
    void nextTick(() =>
      scrollArea.value?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true }),
    )
  },
)

async function saveInvestment(): Promise<boolean> {
  if (!investmentSetup.value) return (await investmentForm.value?.save()) ?? false
  void setupForm.value?.create()
  return false
}

const {
  form,
  editing,
  PAD_KEYS,
  SAVE_LABEL,
  amountShown,
  CALC_OPS,
  KEY_OPS,
  calcTerms,
  calcShown,
  calcResultShown,
  currencySymbol,
  operate,
  settleCalc,
  press,
  accountOptions,
  assetOptions,
  instrumentOptions,
  destinationOptions,
  investmentTotal,
  needsDestination,
  isTradeType,
  showOperation,
  SIDE_OPTIONS,
  categoryOptions,
  categoryChoices,
  selectedCategoryLabel,
  recentCategoryChoices,
  typeIndex,
  dateLine,
  dateSummary,
  dateChipText,
  pickDate,
  resetForNew,
  fillFromPending,
  bareAmount,
  fromShown,
  save,
} = useEntryForm({
  refuse: (field, message) => fieldError.refuse(field, message),
  validateDate: () => datePicker.value?.validate() ?? false,
  saveInvestment,
  afterReset: () => {
    guard.reset()
    if (scrollArea.value) scrollArea.value.scrollTop = 0
    amountInput.value?.focus({ preventScroll: true })
  },
  investmentOnly: () => investmentOnly.value,
})
const fieldError = useFieldError({
  amount: () => form.amount,
  description: () => form.description,
  units: () => form.units,
  unitPrice: () => form.unitPrice,
})
// Another type asks for other fields: the refused one may no longer be there.
watch(() => form.type, fieldError.clear, { flush: 'sync' })

function decideInvestmentSetup(): void {
  // Opened on an account, that one will do even when it is archived.
  const lacking = investmentMissing.value.filter(
    (item) => item !== 'investment' || !investmentPreset.value?.destinationAccountId,
  )
  investmentSetup.value = investmentOnly.value && lacking.length > 0
}
watch(investmentOnly, decideInvestmentSetup, { flush: 'sync' })

// Each opening mounts the investment form afresh, so it starts empty.
const openings = ref(0)
// A new movement fills the screen on a phone, with its own keypad for the amount
// (no system keyboard), and is a modal on the desktop. Reviewing a pending
// movement, and an investment from Inversión on a phone, keep the bottom sheet.
const narrow = ref(false)
const full = computed(() => narrow.value && !editing.value && !investmentOnly.value)
const sheet = computed(() => editing.value || (narrow.value && !full.value))
// Presentations that grow out of their opener by clipping to it, not by scaling.
const clipped = computed(() => sheet.value || full.value)
// The figure shrinks with its length so a big amount, or a sum, still fits the screen.
// The figure is 44px, and shrinks only as far as its line needs to fit the
// screen, a sum included. Below 24px the line scrolls instead, its end in view.
const FIGURE_SIZE = 44
const FIGURE_MIN = 24
const figureSize = ref(FIGURE_SIZE)
const figureLine = useTemplateRef<HTMLElement>('figureLine')
/** A line that does not fit even at its smallest: its start fades out. */
const figureClipped = ref(false)
watch([calcShown, amountShown, calcResultShown, full], async () => {
  figureSize.value = FIGURE_SIZE
  await nextTick()
  const line = figureLine.value
  if (!line) return
  const fits = line.clientWidth / line.scrollWidth
  if (fits < 1) figureSize.value = Math.max(FIGURE_MIN, Math.floor(FIGURE_SIZE * fits))
  await nextTick()
  line.scrollLeft = line.scrollWidth
  figureClipped.value = line.scrollWidth > line.clientWidth + 1
})
function onPadKey(event: KeyboardEvent): void {
  if (!full.value || event.target instanceof HTMLInputElement) return
  if (event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === '=') {
    event.preventDefault()
    settleCalc()
    return
  }
  const op = KEY_OPS[event.key]
  if (op) {
    event.preventDefault()
    operate(op)
    return
  }
  const key = event.key === 'Backspace' ? '⌫' : event.key === '.' ? ',' : event.key
  if (!(PAD_KEYS as readonly string[]).includes(key)) return
  event.preventDefault()
  press(key)
}

/** The operators, and erasing back into the sum, typed while the figure has the focus. */
function onAmountKey(event: KeyboardEvent): void {
  if (!full.value || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === '=') {
    event.preventDefault()
    settleCalc()
    return
  }
  const op = KEY_OPS[event.key]
  if (op || (event.key === 'Backspace' && !form.amount && calcTerms.value.length)) {
    event.preventDefault()
    if (op) operate(op)
    else press('⌫')
  }
}

/**
 * An edit in the full screen's figure. The dots around what was typed or pasted
 * are the thousands we put there; the ones inside it may be its decimal sign.
 */
function editAmount(input: HTMLInputElement, event: InputEvent): boolean {
  const caret = input.selectionStart ?? input.value.length
  const added = event.data ?? ''
  // The browser may keep back what was pasted, or drop its line break.
  if (!added && !event.inputType.startsWith('delete')) return false
  if (!input.value.slice(0, caret).endsWith(added)) return false
  const before = input.value.slice(0, caret - added.length).replaceAll('.', '')
  const after = input.value.slice(caret).replaceAll('.', '')
  const typed = fromShown(bareAmount(added, before))
  const amount = `${before}${typed}${after}`
  // Only a deletion takes digits away: a lone «€» over the figure leaves it as it was.
  if ((typed || !added) && /^\d*(?:,\d*)?$/.test(amount))
    form.amount = amount.replace(/^0+(?=\d)/, '')

  const shown = amountShown.value
  input.value = shown
  // The caret keeps the same digits after it, and a deletion crosses the dot.
  let position = shown.length
  for (let left = after.length; left > 0 && position > 0;) if (shown[--position] !== '.') left -= 1
  if (event.inputType === 'deleteContentBackward' && shown[position - 1] === '.') position -= 1
  input.setSelectionRange(position, position)
  return true
}

function updateAmount(event: Event): void {
  const input = event.target
  if (!(input instanceof HTMLInputElement)) return
  if (full.value && event instanceof InputEvent && editAmount(input, event)) return
  const compact = bareAmount(input.value)
  const after = input.value.slice(input.selectionStart ?? undefined).replace(/[\s€]/g, '')
  if (
    (compact || !input.value) &&
    /^\d*(?:[.,]\d*)?$|^\d{1,3}(?:\.\d{3})+(?:\.\d{0,3}|,\d*)?$|^\d{1,3}(?:,\d{3})+\.\d+$/.test(
      compact,
    )
  ) {
    form.amount = full.value ? fromShown(compact) : compact
  }
  input.value = full.value ? amountShown.value : form.amount
  // The caret keeps the same characters after it.
  const position = Math.max(0, input.value.length - after.length)
  input.setSelectionRange(position, position)
}

// --- Opening and closing -------------------------------------------------

let opener: HTMLElement | null = null
let closeTimer: ReturnType<typeof setTimeout> | undefined
let resizeObserver: ResizeObserver | undefined

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

// The mini modal (desktop) and the bottom sheet (phone) grow out of what opened
// them (the FAB, Apuntar, Comprar…): the box is clipped to that button, in the
// button's colour, and opens to the full surface as the colour turns to the
// panel and the content fades in. Closing runs it back into the button. A sheet
// dragged down leaves by its edge instead. The side panel has no morph.
const MORPH_EASE = 'cubic-bezier(0.2, 0, 0, 1)'
// Durations mirror DESIGN.md («Hoja / panel de alta»); the no-opener fallback
// keyframes at the end of the stylesheet carry the mini modal's 220/180ms too.
const MORPH_MS = { mini: { in: 220, out: 180 }, sheet: { in: 380, out: 260 } }
let morphing: Animation[] = []

function morphKeyframes(element: HTMLElement): {
  shape: Keyframe[]
  colour: Keyframe[]
  opener: string
  panel: string
  content: Keyframe[]
} | null {
  const sidePanel = sheet.value && !narrow.value
  // Focus can rest on the page itself: that is no button to grow from.
  const origin = opener === document.body || opener === document.documentElement ? null : opener
  if (sidePanel || !origin?.isConnected) return null
  const from = origin.getBoundingClientRect()
  if (!from.width || !from.height) return null
  const box = element.getBoundingClientRect()
  const openerStyle = getComputedStyle(origin)
  const radius = Math.min(parseFloat(openerStyle.borderTopLeftRadius) || 0, from.height / 2)
  const surfaceRadius = parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0
  const panel = getComputedStyle(element).backgroundColor
  const colour = /rgba?\(.*,\s*0\)$|transparent/.test(openerStyle.backgroundColor)
    ? panel
    : openerStyle.backgroundColor
  // Bounds are viewport pixels; clip-path lengths are scaled by the frame's zoom.
  const zoom = Number(getComputedStyle(element).getPropertyValue('--ui-zoom')) || 1
  const inset = (distance: number) => `${distance / zoom}px`
  const start = `inset(${inset(from.top - box.top)} ${inset(box.right - from.right)} ${inset(box.bottom - from.bottom)} ${inset(from.left - box.left)} round ${radius}px)`
  const end = `inset(0px 0px 0px 0px round ${surfaceRadius}px ${surfaceRadius}px 0px 0px)`
  // The mini modal opens beside its opener, not over it: there is nothing of it
  // under the button to clip, so it grows from the button's rectangle by moving
  // and scaling (from the top left corner, see `.entry-mini`).
  const grow = `translate(${(from.left - box.left) / zoom}px, ${(from.top - box.top) / zoom}px) scale(${from.width / box.width}, ${from.height / box.height})`
  return {
    shape: clipped.value
      ? [{ clipPath: start }, { clipPath: end }]
      : [{ transform: grow }, { transform: 'none' }],
    // Linear, apart from the shape's easing: the colour turns while it grows.
    colour: [
      { backgroundColor: colour },
      { backgroundColor: panel, offset: 0.4 },
      { backgroundColor: panel },
    ],
    opener: colour,
    panel,
    content: [{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }],
  }
}

function stopMorph(): void {
  morphing.forEach((animation) => animation.cancel())
  morphing = []
}

/** Grows the sheet out of its opener; false when there is nothing to grow from. */
function morphIn(element: HTMLElement): boolean {
  stopMorph()
  if (reducedMotion()) return false
  // Marked first so that the sheet's own slide-up animation (`animate-sheet-in`)
  // is off when the box is measured: it would offset it by 48px.
  element.setAttribute('data-morph', '')
  const frames = morphKeyframes(element)
  if (!frames) {
    element.removeAttribute('data-morph')
    return false
  }
  const duration = MORPH_MS[clipped.value ? 'sheet' : 'mini'].in
  morphing = [
    element.animate(frames.shape, { duration, easing: MORPH_EASE }),
    element.animate(frames.colour, { duration, easing: 'linear' }),
    ...[...element.children].map((child) =>
      child.animate(frames.content, { duration, easing: 'linear' }),
    ),
  ]
  return true
}

/** Runs the sheet back into its opener, then `done`; false when it can't. */
function morphOut(element: HTMLElement, done: () => void): boolean {
  if (reducedMotion() || element.style.transform) return false
  const frames = morphKeyframes(element)
  if (!frames) return false
  stopMorph()
  element.setAttribute('data-morph', '')
  const options = {
    duration: MORPH_MS[clipped.value ? 'sheet' : 'mini'].out,
    easing: 'cubic-bezier(0.4, 0, 0.2, 1)',
    fill: 'forwards',
  } as const
  const shape = element.animate(frames.shape.toReversed(), options)
  // The mini modal is the panel's colour while it still carries content, turns
  // to the opener's early (the shape is eased: it is already small at half the
  // time) and fades out over the real button at the end, so that neither its
  // label nor its lack of shadow pop in when the dialog closes. The bottom
  // sheet keeps the opening's colours, reversed.
  const { opener: toOpener, panel: toPanel } = frames
  const colour: Keyframe[] = sheet.value
    ? frames.colour.toReversed()
    : [
        { backgroundColor: toPanel, opacity: 1 },
        { backgroundColor: toPanel, opacity: 1, offset: 0.1 },
        { backgroundColor: toOpener, opacity: 1, offset: 0.6 },
        { backgroundColor: toOpener, opacity: 1, offset: 0.8 },
        { backgroundColor: toOpener, opacity: 0 },
      ]
  morphing = [
    shape,
    element.animate(colour, { ...options, easing: 'linear' }),
    ...[...element.children].map((child) =>
      child.animate([{ opacity: 1 }, { opacity: 0, offset: 0.45 }, { opacity: 0 }], {
        ...options,
        easing: 'linear',
      }),
    ),
  ]
  shape.finished.then(done, () => {})
  return true
}

function placeDialog(): void {
  const element = dialog.value
  if (!element?.open || sheet.value) return

  const viewport = window.visualViewport
  const viewportLeft = viewport?.offsetLeft ?? 0
  const viewportTop = viewport?.offsetTop ?? 0
  const viewportWidth = viewport?.width ?? document.documentElement.clientWidth
  const viewportHeight = viewport?.height ?? document.documentElement.clientHeight
  // Trigger bounds and the visual viewport use viewport pixels; style lengths
  // are scaled by the Neon frame's desktop zoom.
  const zoom = Number(getComputedStyle(element).getPropertyValue('--ui-zoom')) || 1
  if (full.value) {
    // The keyboard takes room from the visual viewport: the screen follows it so
    // the save buttons stay above the keyboard.
    element.style.setProperty('--entry-full-top', `${viewportTop / zoom}px`)
    const height = `${viewportHeight / zoom}px`
    const resized = element.style.getPropertyValue('--entry-full-height') !== height
    element.style.setProperty('--entry-full-height', height)
    // Only then: a pan of the viewport must not undo the user's own scroll.
    if (resized) showFocused()
    return
  }
  const gutter = 12
  element.style.setProperty('--entry-max-height', `${(viewportHeight - 2 * gutter) / zoom}px`)
  const width = element.offsetWidth * zoom
  const height = element.offsetHeight * zoom
  const trigger = opener?.getBoundingClientRect()
  const anchored = trigger && trigger.width > 0 && trigger.height > 0
  const viewportBottom = viewportTop + viewportHeight
  const below = anchored && trigger.bottom + gutter + height <= viewportBottom - gutter
  const top = anchored
    ? below
      ? trigger.bottom + gutter
      : trigger.top - height - gutter
    : viewportTop + (viewportHeight - height) / 2
  const left = anchored ? trigger.right - width : viewportLeft + (viewportWidth - width) / 2
  const x = clamp(left, viewportLeft + gutter, viewportLeft + viewportWidth - width - gutter)
  const y = clamp(top, viewportTop + gutter, viewportBottom - height - gutter)
  element.style.setProperty('--entry-x', `${x / zoom}px`)
  element.style.setProperty('--entry-y', `${y / zoom}px`)
  element.style.setProperty('--entry-from-x', anchored ? `${(trigger.left - x) / zoom}px` : '0px')
  element.style.setProperty('--entry-from-y', anchored ? `${(trigger.top - y) / zoom}px` : '0px')
  element.style.setProperty('--entry-from-width', anchored ? String(trigger.width / width) : '0.97')
  element.style.setProperty(
    '--entry-from-height',
    anchored ? String(trigger.height / height) : '0.97',
  )
}

function showFocused(): void {
  const focused = document.activeElement
  if (!focused || !scrollArea.value?.contains(focused)) return
  // The keypad moves with the scroll, and an open picker is a layer of its own.
  if (dock.value?.contains(focused) || focused.closest('[popover]')) return
  showField(focused)
}

/** The keypad writes in the amount: while it stays fixed, the amount is in view. */
function showAmount(): void {
  if (amountInput.value && dock.value?.getClientRects().length) showField(amountInput.value)
}

/** Scrolls a field of the full screen out from under what stays fixed at the bottom. */
function showField(element: Element): void {
  const scroller = scrollArea.value
  if (!full.value || !scroller || !dock.value || !dockSave.value) return
  const field = (element.closest('label') ?? element).getBoundingClientRect()
  // In a very short window the dock has no box: only its save buttons stay fixed.
  const bottom = (dock.value.getClientRects()[0] ?? dockSave.value.getBoundingClientRect()).top
  const { top } = scroller.getBoundingClientRect()
  if (field.top < top) scroller.scrollTop -= top - field.top
  else if (field.bottom > bottom) scroller.scrollTop += field.bottom - bottom
}

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function present(): void {
  const element = dialog.value
  if (!element) return
  clearTimeout(closeTimer)
  element.removeAttribute('data-closing')
  element.removeAttribute('data-entering')
  element.removeAttribute('data-leaving')
  resetDrag()
  guard.reset()
  // Always empty (or the pending movement's data), even when reopened while
  // the exit animation still runs.
  fromInvestment.value =
    !pending.value && (investmentPreset.value !== null || uiStore.ui.activeSection === 'investment')
  narrow.value = !window.matchMedia('(width >= 61.3125rem)').matches
  openings.value++
  fieldError.clear()
  if (pending.value) fillFromPending(pending.value)
  else resetForNew(undefined, fromInvestment.value)
  decideInvestmentSetup()
  const returnTo = takeReturnFocus()
  if (!element.open) {
    opener =
      returnTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    element.showModal?.()
  } else if (returnTo) {
    opener = returnTo
  }
  if (scrollArea.value) scrollArea.value.scrollTop = 0
  element.removeAttribute('data-morph')
  stopMorph()
  void nextTick(() => {
    // The form was just reset: measure once the DOM shows it (classes and
    // height of the new presentation), not the previous one.
    if (!sheet.value) placeDialog()
    // Without an opener the mini modal fades in centred (`data-entering`).
    if (!morphIn(element) && !sheet.value) element.setAttribute('data-entering', '')
    // An investment opened from an asset is already half filled: the first empty field.
    const first =
      amountInput.value ??
      [...(scrollArea.value?.querySelectorAll<HTMLInputElement>('input') ?? [])].find(
        (input) => !input.value,
      ) ??
      scrollArea.value?.querySelector<HTMLElement>('input')
    first?.focus({ preventScroll: true })
    if (!editing.value) amountInput.value?.select()
  })
}

function dismiss(): void {
  const element = dialog.value
  if (!element?.open) return
  guard.reset()
  const finish = () => {
    element.removeAttribute('data-closing')
    element.removeAttribute('data-entering')
    element.removeAttribute('data-morph')
    element.removeAttribute('data-leaving')
    stopMorph()
    element.close()
    resetDrag()
    const fallback = takeFocusFallback()
    ;(opener?.isConnected ? opener : fallback)?.focus()
    opener = null
  }
  if (reducedMotion()) return finish()
  element.setAttribute('data-leaving', '')
  if (morphOut(element, finish)) return
  element.setAttribute('data-closing', '')
  closeTimer = setTimeout(finish, EXIT_MS)
}

watch(open, (value) => void nextTick(() => (value ? present() : dismiss())))
onMounted(() => {
  resizeObserver = new ResizeObserver(placeDialog)
  if (dialog.value) resizeObserver.observe(dialog.value)
  window.addEventListener('resize', placeDialog)
  window.visualViewport?.addEventListener('resize', placeDialog)
  window.visualViewport?.addEventListener('scroll', placeDialog)
  if (open.value) present()
})

onBeforeUnmount(() => {
  clearTimeout(closeTimer)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', placeDialog)
  window.visualViewport?.removeEventListener('resize', placeDialog)
  window.visualViewport?.removeEventListener('scroll', placeDialog)
})

// --- Drag to close (bottom sheet only) -----------------------------------

const DRAG_IGNORE = 'button, a, input, select, textarea, summary, label, [role="button"]'
let dragStart: { y: number; at: number; pointerId: number } | null = null
let lastMove: { y: number; at: number } | null = null
let previousMove: { y: number; at: number } | null = null
let dragPointer: number | null = null
let dragging = false

function setOffset(offset: number, animated: boolean): void {
  const element = dialog.value
  if (!element) return
  element.style.transition = animated ? 'transform 320ms var(--ease-drawer)' : 'none'
  element.style.transform = offset ? `translateY(${offset}px)` : ''
}

function resetDrag(): void {
  dragStart = lastMove = previousMove = null
  dragPointer = null
  dragging = false
  dialog.value?.style.removeProperty('--entry-drag-from')
  setOffset(0, false)
}

function onDragStart(event: PointerEvent): void {
  // The grip only takes layout in the bottom sheet: in the side panel there
  // is nothing to drag.
  if (!grip.value || grip.value.offsetParent === null || dragStart) return
  if (event.isPrimary === false || event.button > 0) return
  if ((event.target as Element).closest(DRAG_IGNORE)) return
  dragStart = { y: event.clientY, at: event.timeStamp, pointerId: event.pointerId }
  lastMove = previousMove = { y: event.clientY, at: event.timeStamp }
  dragPointer = event.pointerId
  dragging = false
  ;(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onDragMove(event: PointerEvent): void {
  if (!dragStart || !lastMove || event.pointerId !== dragPointer) return
  const delta = event.clientY - dragStart.y
  if (!dragging) {
    if (Math.abs(delta) <= TAP_SLOP) return
    dragging = true
  }
  previousMove = lastMove
  lastMove = { y: event.clientY, at: event.timeStamp }
  // Upwards it yields less and less (square root).
  setOffset(delta >= 0 ? delta : -Math.sqrt(-delta) * 2, false)
}

function onDragEnd(event: PointerEvent): void {
  if (!dragStart || !previousMove || !lastMove) return
  if (event.pointerId !== dragPointer) return
  const element = dialog.value
  if (!element) {
    dragStart = lastMove = previousMove = null
    dragPointer = null
    dragging = false
    return
  }
  const wasDragging = dragging
  const delta = event.clientY - dragStart.y
  const height = element.offsetHeight
  // A finger that stopped before lifting is not a flick, and a cancelled
  // gesture never closes the sheet.
  const fresh = event.timeStamp - lastMove.at <= FLICK_WINDOW_MS
  const velocity = fresh ? releaseVelocity(previousMove, lastMove) : 0
  const close =
    wasDragging &&
    event.type !== 'pointercancel' &&
    shouldCloseSheet(Math.max(delta, 0), height, velocity)
  dragStart = lastMove = previousMove = null
  dragPointer = null
  dragging = false
  if (close && guard.dismiss()) {
    element.style.setProperty('--entry-drag-from', `${Math.max(delta, 0)}px`)
  } else if (wasDragging) {
    setOffset(0, true)
  } else {
    element.style.removeProperty('--entry-drag-from')
    setOffset(0, false)
  }
}

const fieldClass = ENTRY_FIELD_CLASS
const labelClass = ENTRY_LABEL_CLASS
</script>

<template>
  <dialog
    id="neon-entry-sheet"
    ref="dialog"
    class="neon-entry bg-panel text-text flex-col overflow-clip p-0 open:flex"
    :class="
      sheet
        ? 'entry-review rounded-t-sheet shadow-sheet frame:m-0 frame:ms-auto frame:h-(--ui-dvh) frame:max-h-(--ui-dvh) frame:w-[380px] frame:rounded-none frame:border-s frame:border-line frame:shadow-float motion-safe:max-frame:open:animate-sheet-in motion-safe:frame:open:animate-side-in mx-auto mbs-auto mbe-0 max-h-[88%] w-full max-w-140 backdrop:bg-[oklch(0%_none_none/0.55)]'
        : full
          ? 'entry-full motion-safe:open:animate-sheet-in'
          : 'entry-mini rounded-sheet shadow-float backdrop:bg-[oklch(0%_none_none/0.28)]'
    "
    aria-labelledby="neon-entry-title"
    @pointerdown="backdrop.pointerdown"
    @pointercancel="backdrop.pointercancel"
    @click="backdrop.click"
    @keydown="onPadKey"
  >
    <div class="flex min-h-0 min-w-0 flex-1 flex-col" :class="full && 'mx-auto w-full max-w-140'">
      <div
        class="shrink-0"
        :class="
          sheet
            ? 'frame:px-card frame:pbs-card px-group pbs-sibling touch-none'
            : full
              ? 'px-group pbs-[max(var(--spacing-group),env(safe-area-inset-top,0px))]'
              : 'px-card pbs-card'
        "
        @pointerdown="onDragStart"
        @pointermove="onDragMove"
        @pointerup="onDragEnd"
        @pointercancel="onDragEnd"
      >
        <div
          v-if="sheet"
          ref="grip"
          class="bg-ctrl-line frame:hidden rounded-pill mbe-group mx-auto h-1 w-9"
          aria-hidden="true"
        ></div>
        <header v-if="full" class="gap-item grid grid-cols-[44px_minmax(0,1fr)_44px] items-center">
          <button
            type="button"
            class="text-soft outline-accent grid size-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            aria-label="Cerrar"
            @click="closeEntrySheet"
          >
            <svg
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
          <h2 id="neon-entry-title" class="sr-only">Nuevo movimiento</h2>
          <!-- The title is the type: «Gasto ▾» opens the four types. -->
          <div class="justify-self-center text-[16px] tracking-tight" data-entry-type-menu>
            <NeonChoiceMenu
              look="link"
              placement="start"
              label="Tipo de movimiento"
              :text="ENTRY_TYPES[typeIndex]?.label ?? 'Gasto'"
              :groups="[{ key: 'type', options: ENTRY_TYPES, value: form.type }]"
              @select="(_key, value) => (form.type = value)"
            />
          </div>
          <span aria-hidden="true"></span>
        </header>
        <header
          v-else
          class="gap-sibling flex items-center justify-between"
          :class="sheet ? 'mbe-sibling' : 'mbe-item'"
        >
          <div class="gap-bond grid min-w-0">
            <p v-if="editing" class="text-muted text-label tracking-label font-extrabold uppercase">
              Por confirmar
            </p>
            <h2
              id="neon-entry-title"
              :class="
                editing
                  ? 'font-display text-h1-detail tracking-h1 leading-[1.15] font-bold'
                  : 'text-[20px] leading-tight font-extrabold tracking-tight'
              "
            >
              {{
                editing
                  ? 'Editar y confirmar'
                  : investmentOnly
                    ? investmentPreset?.symbol
                      ? `${OPERATION_TITLE[operationSide]} ${investmentPreset.symbol}`
                      : 'Nueva inversión'
                    : 'Nuevo movimiento'
              }}
            </h2>
          </div>
          <button
            type="button"
            class="text-soft outline-accent grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
            :class="sheet ? 'border-ctrl-line border' : 'bg-panel2'"
            aria-label="Cerrar"
            @click="closeEntrySheet"
          >
            <svg
              class="size-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </header>
      </div>

      <NeonScrollArea
        id="neon-entry-form"
        ref="scrollBox"
        as="form"
        axis="y"
        class="flex-1"
        :scroller-class="[
          '@container overscroll-contain',
          editing
            ? 'frame:px-card gap-group px-group grid grid-cols-[minmax(0,1fr)] content-start pbe-[calc(var(--spacing-card)+env(safe-area-inset-bottom,0px))]'
            : [
                'gap-group flex flex-col px-(--entry-gutter) *:shrink-0',
                sheet || full
                  ? '[--entry-gutter:var(--spacing-group)]'
                  : '[--entry-gutter:var(--spacing-card)]',
                !sheet && 'pbs-group',
                full && '[container-type:size]',
                sheet &&
                  investmentSetup &&
                  'pbe-[calc(var(--spacing-group)+env(safe-area-inset-bottom,0px))]',
              ],
        ]"
        autocomplete="off"
        novalidate
        @focusin="showFocused"
        @submit.prevent="save()"
      >
        <template v-if="full">
          <p
            class="text-muted -mbe-item mbs-auto text-center text-[13px] font-bold"
            aria-live="polite"
          >
            {{ dateLine }}
          </p>
          <!-- The figure is the screen: centred, and it shrinks as it grows. The input clips
               its last digit with a tighter tracking. -->
          <label
            ref="figureLine"
            class="font-display pbs-sibling gap-x-bond flex h-[calc(44px*1.1+12px)] w-full [scrollbar-width:none] items-center [justify-content:safe_center] overflow-x-auto leading-[1.1] font-semibold tracking-[-0.025em] tabular-nums *:shrink-0"
            :class="
              figureClipped && '[mask-image:linear-gradient(to_right,transparent,black_3rem)]'
            "
            :style="{ fontSize: `${figureSize}px` }"
          >
            <span
              v-if="!calcTerms.length"
              aria-hidden="true"
              :class="form.amount ? 'text-text' : 'text-muted'"
              >{{ currencySymbol }}</span
            >
            <!-- A sum is grey («110 + 5 =») and only what it comes to is bright («€ 115»). -->
            <span v-if="calcTerms.length" class="text-muted whitespace-nowrap">{{
              calcShown
            }}</span>
            <input
              ref="amountInput"
              :value="amountShown"
              name="amount"
              inputmode="none"
              :placeholder="calcTerms.length ? '' : '0'"
              aria-label="Importe"
              class="caret-accent placeholder:text-muted field-sizing-content min-w-[0.62em] rounded-lg bg-transparent p-0 text-center outline-none"
              :class="calcTerms.length > 0 && 'text-muted'"
              v-bind="fieldError.attrs('amount')"
              @input="updateAmount"
              @keydown="onAmountKey"
            />
            <template v-if="calcTerms.length && form.amount">
              <span class="text-muted" aria-hidden="true">=</span>
              <span class="whitespace-nowrap" aria-live="polite">
                {{ currencySymbol }}&nbsp;{{ calcResultShown }}
              </span>
            </template>
          </label>
          <NeonFieldError v-bind="fieldError.shown('amount')" class="-mbs-item text-center" />

          <div class="-mbe-item gap-item grid grid-cols-2">
            <NeonEntryPicker
              v-model="form.accountId"
              tile
              :icon="ACCOUNT_ICON"
              :label="needsDestination ? 'De' : 'Cuenta'"
              :options="accountOptions"
            />
            <NeonEntryPicker
              v-if="needsDestination"
              v-model="form.destinationAccountId"
              tile
              :icon="ACCOUNT_ICON"
              label="A"
              :options="destinationOptions"
            />
            <NeonEntryPicker
              v-model="form.categoryId"
              tile
              label="Categoría"
              searchable
              :class="needsDestination && 'col-span-full'"
              :icon="categoryIcon(form.type, selectedCategoryLabel)"
              :options="categoryChoices"
              :recent="recentCategoryChoices"
            />
            <!-- The note gets the width; the day is only its icon. -->
            <div class="gap-item col-span-full flex items-center">
              <label
                class="bg-panel2 rounded-pill focus-within:outline-accent gap-sibling ps-group pe-group flex min-h-11 min-w-0 flex-1 items-center outline-2 outline-transparent"
              >
                <svg
                  class="text-soft size-4.5 shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 20h4L19 9l-4-4L4 16v4zM13 7l4 4" />
                </svg>
                <span class="sr-only">Nota</span>
                <input
                  v-model="form.description"
                  name="description"
                  maxlength="140"
                  placeholder="Añadir nota"
                  enterkeyhint="done"
                  class="placeholder:text-soft min-w-0 flex-1 bg-transparent text-[16px] font-bold outline-none"
                />
              </label>
              <NeonEntryDatePicker
                :key="openings"
                ref="datePicker"
                v-model:accounting-month="form.month"
                chip
                :text="dateChipText"
                :months="MONTH_OPTIONS"
                :model-value="form.date"
                @update:model-value="pickDate"
              />
            </div>
          </div>
        </template>

        <div
          v-if="!fromInvestment && !full"
          class="p-bond relative flex"
          :class="editing ? 'bg-panel2 rounded-pill gap-bond' : 'bg-bg rounded-pill gap-bond'"
          :style="editing ? undefined : { '--entry-type-index': typeIndex }"
          role="radiogroup"
          aria-label="Tipo de movimiento"
          data-form-kind
        >
          <span
            v-if="!editing"
            class="inset-bond gap-bond pointer-events-none absolute grid grid-cols-4"
            aria-hidden="true"
          >
            <span class="entry-type-indicator bg-panel2 rounded-pill" />
          </span>
          <button
            v-for="option in ENTRY_TYPES"
            :key="option.value"
            type="button"
            role="radio"
            :aria-checked="form.type === option.value"
            :data-entry-type="option.value"
            class="px-bond relative min-h-11 min-w-0 flex-1 font-bold active:brightness-90"
            :class="[
              editing
                ? 'outline-accent rounded-pill px-item min-h-9 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2'
                : 'rounded-pill text-[14px] underline-offset-4 focus-visible:underline focus-visible:outline-2 focus-visible:outline-transparent',
              form.type === option.value
                ? editing
                  ? 'bg-sel-bg text-sel-text'
                  : 'text-text'
                : editing
                  ? 'text-soft'
                  : 'text-muted',
            ]"
            @click="form.type = option.value"
          >
            {{ option.label }}
          </button>
        </div>

        <NeonEntryInvestmentSetup v-if="investmentSetup" ref="setupForm" :key="openings" />
        <NeonEntryInvestment
          v-else-if="investmentOnly"
          ref="investmentForm"
          :key="openings"
          :preset="investmentPreset"
        />

        <label
          v-if="!showOperation && !investmentOnly && !full"
          class="gap-bond grid grid-cols-[minmax(0,1fr)]"
          :class="!editing && 'group bg-bg px-card pbs-group pbe-card rounded-[20px]'"
        >
          <span :class="[labelClass, !editing && 'group-focus-within:text-accent-text']"
            >Importe</span
          >
          <span
            class="gap-item flex items-baseline"
            :class="editing && 'border-ctrl-line pbe-item border-be-2'"
          >
            <input
              ref="amountInput"
              :value="form.amount"
              name="amount"
              inputmode="decimal"
              placeholder="0,00"
              aria-label="Importe"
              class="font-display text-text placeholder:text-muted min-w-0 flex-1 rounded-sm bg-transparent leading-tight tracking-[-0.035em]"
              :class="
                editing
                  ? 'outline-accent text-[32px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2'
                  : 'caret-accent text-[34px] font-semibold outline-2 outline-transparent'
              "
              v-bind="fieldError.attrs('amount')"
              @input="updateAmount"
            />
            <span
              aria-hidden="true"
              class="font-display text-muted text-[20px] leading-tight font-bold"
            >
              {{ currencySymbol }}
            </span>
          </span>
        </label>
        <NeonFieldError v-if="!full" v-bind="fieldError.shown('amount')" class="-mbs-item" />

        <label v-if="editing" :class="labelClass">
          Descripción
          <input
            v-model="form.description"
            name="description"
            maxlength="140"
            v-bind="fieldError.attrs('description')"
            :class="fieldClass"
          />
        </label>
        <NeonFieldError v-bind="fieldError.shown('description')" class="-mbs-item" />

        <div v-if="editing" class="gap-sibling grid grid-cols-[repeat(2,minmax(0,1fr))]">
          <label :class="labelClass">
            Categoría
            <select v-model="form.categoryId" name="category" :class="fieldClass">
              <option
                v-for="option in categoryOptions"
                :key="option.id || 'none'"
                :value="option.id"
              >
                {{ option.label }}
              </option>
            </select>
          </label>
          <label :class="labelClass">
            {{ needsDestination ? 'Cuenta origen' : 'Cuenta' }}
            <select v-model="form.accountId" name="accountId" :class="fieldClass">
              <template v-if="showOperation">
                <optgroup v-if="assetOptions.length" label="Activos de inversión">
                  <option v-for="option in assetOptions" :key="option.value" :value="option.value">
                    {{ option.label }}
                  </option>
                </optgroup>
                <optgroup v-if="accountOptions.length" label="Cuentas de efectivo">
                  <option
                    v-for="option in accountOptions"
                    :key="option.value"
                    :value="option.value"
                  >
                    {{ option.label }}
                  </option>
                </optgroup>
              </template>
              <template v-else>
                <option v-for="option in accountOptions" :key="option.value" :value="option.value">
                  {{ option.label }}
                </option>
              </template>
            </select>
          </label>
          <label v-if="needsDestination" :class="[labelClass, 'col-span-full']">
            Cuenta destino
            <select
              v-model="form.destinationAccountId"
              name="destinationAccountId"
              :class="fieldClass"
            >
              <option
                v-for="option in destinationOptions"
                :key="option.value"
                :value="option.value"
              >
                {{ option.label }}
              </option>
            </select>
          </label>
          <NeonEntryDatePicker
            ref="datePicker"
            v-model:accounting-month="form.month"
            :months="MONTH_OPTIONS"
            :model-value="form.date"
            class="col-span-full"
            @update:model-value="pickDate"
          />
        </div>

        <template v-else-if="!investmentOnly && !full">
          <div class="gap-x-sibling gap-y-group grid grid-cols-1 @min-[24rem]:grid-cols-2">
            <NeonEntryPicker
              v-model="form.accountId"
              field
              :icon="ACCOUNT_ICON"
              :label="needsDestination ? 'Cuenta origen' : 'Cuenta'"
              :options="accountOptions"
            />
            <NeonEntryPicker
              v-if="needsDestination"
              v-model="form.destinationAccountId"
              field
              :icon="ACCOUNT_ICON"
              label="Cuenta destino"
              :options="destinationOptions"
            />
            <NeonEntryPicker
              v-model="form.categoryId"
              field
              :class="needsDestination && 'col-span-full'"
              label="Categoría"
              searchable
              :icon="categoryIcon(form.type, selectedCategoryLabel)"
              :options="categoryChoices"
              :recent="recentCategoryChoices"
            />
          </div>

          <NeonEntryDatePicker
            :key="openings"
            ref="datePicker"
            v-model:accounting-month="form.month"
            :text="dateSummary"
            :months="MONTH_OPTIONS"
            :model-value="form.date"
            @update:model-value="pickDate"
          />

          <label :class="labelClass">
            Nota
            <input
              v-model="form.description"
              name="description"
              maxlength="140"
              placeholder="Opcional"
              :class="fieldClass"
            />
          </label>
        </template>

        <fieldset
          v-if="showOperation"
          class="gap-sibling grid min-w-0 grid-cols-[repeat(2,minmax(0,1fr))]"
          data-pending-operation
        >
          <legend :class="[labelClass, 'mbe-item']">Operación</legend>
          <div
            class="bg-panel2 rounded-pill gap-bond p-bond col-span-full flex"
            role="radiogroup"
            aria-label="Operación"
          >
            <button
              v-for="option in SIDE_OPTIONS"
              :key="option.value"
              type="button"
              role="radio"
              :aria-checked="form.side === option.value"
              class="outline-accent rounded-pill px-item min-h-9 flex-1 text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
              :class="form.side === option.value ? 'bg-sel-bg text-sel-text' : 'text-soft'"
              @click="form.side = option.value"
            >
              {{ option.label }}
            </button>
          </div>
          <label :class="labelClass">
            Instrumento
            <select v-model="form.instrumentId" name="instrumentId" :class="fieldClass">
              <option value="" disabled>Elegir instrumento</option>
              <option
                v-for="instrument in instrumentOptions"
                :key="instrument.value"
                :value="instrument.value"
              >
                {{ instrument.label }}
              </option>
            </select>
          </label>
          <label :class="labelClass">
            Hora
            <input v-model="form.time" name="time" type="time" :class="fieldClass" />
          </label>
          <label :class="labelClass">
            Títulos
            <input
              v-model="form.units"
              name="units"
              inputmode="decimal"
              v-bind="fieldError.attrs('units')"
              :class="fieldClass"
            />
          </label>
          <label :class="labelClass">
            Precio por título
            <input
              v-model="form.unitPrice"
              name="unitPrice"
              inputmode="decimal"
              v-bind="fieldError.attrs('unitPrice')"
              :class="fieldClass"
            />
          </label>
          <NeonFieldError v-bind="fieldError.shown('units')" class="col-span-full" />
          <NeonFieldError v-bind="fieldError.shown('unitPrice')" class="col-span-full" />
          <label :class="labelClass">
            Comisiones
            <input v-model="form.fee" name="fee" inputmode="decimal" :class="fieldClass" />
          </label>
          <div class="gap-item grid min-w-0 content-end">
            <span class="text-muted text-[13px] font-bold">Importe total</span>
            <output
              class="font-display flex min-h-[46px] items-center text-[18px] font-bold tabular-nums"
              aria-live="polite"
              data-pending-total
            >
              {{ formatMoney(investmentTotal) }}
            </output>
          </div>
        </fieldset>

        <div v-if="editing" class="gap-item pbs-item grid">
          <button
            type="submit"
            class="bg-accent text-on-accent font-display outline-text rounded-pill px-card min-h-11 w-full border-0 text-[14px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.97]"
          >
            Guardar y confirmar
          </button>
          <button
            type="button"
            class="text-soft outline-accent rounded-pill min-h-11 w-full text-[14px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2"
            @click="closeEntrySheet"
          >
            Cancelar
          </button>
        </div>
        <div
          v-else-if="full"
          ref="dock"
          class="bg-panel gap-bond px-sibling pbs-bond sticky inset-be-0 z-1 mx-[calc(var(--entry-gutter)*-1)] grid pbe-[max(var(--spacing-sibling),env(safe-area-inset-bottom,0px))] [@container(height<400px)]:contents"
        >
          <div
            class="gap-item pbe-bond grid grid-cols-5"
            role="group"
            aria-label="Operaciones"
            @click="showAmount"
          >
            <button
              v-for="{ op, label } in CALC_OPS"
              :key="op"
              type="button"
              class="bg-panel2 text-soft font-display active:bg-ctrl-line outline-accent rounded-pill grid min-h-11 place-items-center text-[20px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[background-color,scale] motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
              :class="calcTerms.at(-1)?.op === op && !form.amount && 'bg-sel-bg! text-sel-text!'"
              :aria-label="label"
              @click="operate(op)"
            >
              {{ op }}
            </button>
            <button
              type="button"
              class="bg-panel2 text-soft font-display active:bg-ctrl-line outline-accent rounded-pill grid min-h-11 place-items-center text-[20px] font-medium focus-visible:outline-2 focus-visible:outline-offset-2 motion-safe:transition-[background-color,scale] motion-safe:duration-140 motion-safe:ease-out motion-safe:active:scale-[0.97]"
              aria-label="Resolver"
              @click="settleCalc"
            >
              =
            </button>
          </div>
          <div
            class="grid grid-cols-3"
            role="group"
            aria-label="Teclado del importe"
            @click="showAmount"
          >
            <button
              v-for="key in PAD_KEYS"
              :key="key"
              type="button"
              class="font-display active:bg-panel2 outline-accent grid min-h-[clamp(44px,7.4dvb,62px)] place-items-center rounded-2xl text-[26px] font-medium tabular-nums focus-visible:outline-2 focus-visible:outline-offset-[-2px] motion-safe:transition-colors motion-safe:duration-120"
              :aria-label="key === '⌫' ? 'Borrar' : key === ',' ? 'Coma decimal' : key"
              @click="press(key)"
            >
              <svg
                v-if="key === '⌫'"
                class="text-soft size-6.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.9"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M21 5H9l-6 7 6 7h12zM17 9l-6 6M11 9l6 6" />
              </svg>
              <template v-else>{{ key }}</template>
            </button>
          </div>
          <div
            ref="dockSave"
            class="gap-bond pbs-item bg-panel z-1 grid [@container(height<400px)]:sticky [@container(height<400px)]:inset-be-0 [@container(height<400px)]:pbe-[max(var(--spacing-sibling),env(safe-area-inset-bottom,0px))]"
          >
            <button
              type="submit"
              class="bg-accent text-on-accent font-display outline-text rounded-pill px-card min-h-13.5 w-full text-[15px] font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 active:brightness-90 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.98]"
            >
              {{ SAVE_LABEL[form.type] }}
            </button>
            <button
              type="button"
              class="text-soft decoration-soft/45 outline-accent rounded-pill min-h-11 text-[14px] font-bold underline underline-offset-[5px] focus-visible:outline-2 focus-visible:outline-offset-2"
              @click="save(true)"
            >
              Guardar y añadir otro
            </button>
          </div>
        </div>
        <div
          v-else-if="!investmentSetup"
          class="bg-panel border-line gap-bond pbs-group @min-[26rem]:gap-sibling sticky inset-be-0 z-1 mx-[calc(var(--entry-gutter)*-1)] mbs-auto flex flex-col border-bs px-(--entry-gutter) @min-[26rem]:flex-row-reverse @min-[26rem]:items-center @min-[26rem]:justify-start"
          :class="
            sheet ? 'pbe-[calc(var(--spacing-group)+env(safe-area-inset-bottom,0px))]' : 'pbe-card'
          "
        >
          <button
            type="submit"
            class="bg-accent text-on-accent font-display outline-text rounded-pill px-card min-h-12 text-[14px] font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 active:brightness-90 motion-safe:transition-transform motion-safe:duration-160 motion-safe:ease-out motion-safe:active:scale-[0.98] @min-[26rem]:min-h-12"
          >
            {{ !investmentOnly ? 'Guardar movimiento' : OPERATION_SAVE[operationSide] }}
          </button>
          <button
            v-if="!investmentOnly"
            type="button"
            class="text-soft decoration-soft/45 outline-accent hover:text-text rounded-pill px-group min-h-12 text-[14px] font-bold underline underline-offset-[5px] focus-visible:outline-2 focus-visible:outline-offset-2"
            @click="save(true)"
          >
            Guardar y añadir otro
          </button>
        </div>
      </NeonScrollArea>
    </div>
  </dialog>
  <NeonDiscardDialog v-model:open="asking" @discard="closeEntrySheet" />
</template>

<style scoped>
.entry-mini {
  position: fixed;
  inset: auto;
  inset-inline-start: var(--entry-x, 12px);
  inset-block-start: var(--entry-y, 12px);
  inline-size: min(480px, calc((100vw - 24px) / var(--ui-zoom, 1)));
  max-block-size: var(--entry-max-height, 80dvb);
  margin: 0;
  transform-origin: 0 0;
}

/* Full screen on a phone. Its top and height follow the visual viewport (see placeDialog).
   Its spacing is in px, like its text: enlarged text does not push the fields under the keypad. */
.entry-full {
  --spacing: 4px;
  --spacing-bond: 4px;
  --spacing-item: 8px;
  --spacing-sibling: 12px;
  --spacing-group: 16px;
  --spacing-card: 24px;
  position: fixed;
  inset: auto;
  inset-inline: 0;
  inset-block-start: var(--entry-full-top, 0px);
  inline-size: 100%;
  max-inline-size: none;
  block-size: var(--entry-full-height, 100dvb);
  max-block-size: none;
  margin: 0;
  border-radius: 0;
}

.entry-type-indicator {
  transform: translateX(calc(var(--entry-type-index) * (100% + 0.125rem)));
  box-shadow:
    inset 0 1px 0 color-mix(in oklch, var(--color-text) 6%, transparent),
    0 2px 8px oklch(0% none none / 0.3);
}

@media (prefers-reduced-motion: no-preference) {
  .entry-type-indicator {
    transition: transform 220ms ease-in-out;
  }

  .entry-mini[data-entering] {
    animation: neon-mini-in 220ms var(--ease-out-expo);
    transform-origin: 0 0;
  }

  .entry-mini[data-closing] {
    animation: neon-mini-out 180ms var(--ease-out) forwards;
    transform-origin: 0 0;
  }

  .entry-review[data-closing],
  .entry-full[data-closing] {
    animation: neon-entry-out 200ms var(--ease-out) forwards;
  }

  /* Growing out of its opener (morphIn) instead of sliding up. */
  .entry-review[data-morph],
  .entry-full[data-morph] {
    animation: none;
  }

  /* The veil fades in and out (durations in DESIGN.md). */
  .neon-entry::backdrop {
    animation: neon-fade-in 240ms ease-out;
  }

  .neon-entry[data-leaving]::backdrop {
    animation: neon-entry-veil-out 200ms ease-out forwards;
  }
}

@media (prefers-reduced-motion: no-preference) and (width >= 61.3125rem) {
  .neon-entry::backdrop {
    animation-duration: 260ms;
  }
}

/* As a side panel it goes back out through its edge, whole (`anim-panel`). */
@media (prefers-reduced-motion: no-preference) and (width >= 61.3125rem) {
  .entry-review[data-closing] {
    animation: neon-panel-out 200ms cubic-bezier(0.4, 0, 1, 1) forwards;
  }
}

@keyframes neon-panel-out {
  to {
    transform: translateX(100%);
  }
}

@keyframes neon-entry-veil-out {
  to {
    opacity: 0;
  }
}

/* No opener: the mini modal, centred, fades and pops in and out (`--entry-from-*` is 0.97 then). */
@keyframes neon-mini-in {
  from {
    opacity: 0;
    transform: translate(var(--entry-from-x), var(--entry-from-y))
      scale(var(--entry-from-width), var(--entry-from-height));
  }
}

@keyframes neon-mini-out {
  to {
    opacity: 0;
    transform: translate(var(--entry-from-x), var(--entry-from-y))
      scale(var(--entry-from-width), var(--entry-from-height));
  }
}

@keyframes neon-entry-out {
  from {
    opacity: 1;
    transform: translateY(var(--entry-drag-from, 0px));
  }
  to {
    opacity: 0;
    transform: translateY(calc(var(--entry-drag-from, 0px) + 48px));
  }
}
</style>
