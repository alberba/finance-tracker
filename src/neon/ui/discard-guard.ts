import { onMounted, ref, type Ref } from 'vue'

/** Where something can be left half written. `data-keeps-typed`: closing the sheet loses nothing. */
const FORM = 'form:not([role="search"], [data-keeps-typed]), [data-edits]'
/** Which kind of thing the form is for (an expense, a sale…): changing it alone loses nothing. */
const KIND = '[data-form-kind]'
/** Buttons that change the form without an `input` event: choices, and whatever `data-edits` groups. */
const CHOICE = 'form :is([aria-pressed], [role="radio"], [role="switch"]), [data-edits] button'
const OPEN_MENU = '[aria-haspopup="menu"][aria-expanded="true"]'

/**
 * Asks before a sheet closed by accident (Escape, the «Back» gesture, the scrim, a drag) drops what
 * was typed in it. Only the person's own input counts, never a value the app fills in. It
 * takes the `cancel` of the `<dialog>`; its owner calls `dismiss` for the scrim and the drag, and
 * shows `NeonDiscardDialog` with `asking`. Buttons that close the sheet call `close` themselves.
 * `unseen` tells of what was typed without an event of its own, as with a keypad.
 */
export function useDiscardGuard(
  dialog: Readonly<Ref<HTMLDialogElement | null>>,
  close: () => void,
  unseen: () => boolean = () => false,
) {
  const asking = ref(false)
  let touched = new Set<Element>()
  let lastFocused: HTMLElement | null = null

  /** The event's target, unless it belongs to another dialog opened from this one. */
  function ownTarget(event: Event): HTMLElement | null {
    const { target } = event
    return target instanceof HTMLElement && target.closest('dialog') === dialog.value
      ? target
      : null
  }

  function onInput(event: Event): void {
    const field = ownTarget(event)
    if (!field?.closest(FORM) || field.matches('[role="searchbox"]')) return
    touched.add(field)
  }

  function onClick(event: Event): void {
    const choice = ownTarget(event)?.closest(CHOICE)
    const form = choice?.closest(FORM)
    if (form && !choice?.closest(KIND)) touched.add(form)
  }

  function onFocusin(event: Event): void {
    const target = ownTarget(event)
    if (target && target !== dialog.value) lastFocused = target
  }

  /** A form that is gone, or a field left empty (as saving leaves it), has nothing to lose. */
  function hasTyped(): boolean {
    return (
      unseen() ||
      [...touched].some(
        (element) =>
          element.isConnected &&
          !(
            (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
            !element.value
          ),
      )
    )
  }

  function ask(): void {
    // Pressing the scrim blurs the field: the question gives the focus back to what has it now.
    lastFocused?.focus({ preventScroll: true })
    asking.value = true
  }

  /** Closes the sheet, or asks first; false when it stays open. */
  function dismiss(): boolean {
    if (hasTyped()) {
      ask()
      return false
    }
    close()
    return true
  }

  function onCancel(event: Event): void {
    const element = dialog.value
    // The `cancel` of a file picker bubbles up to here.
    if (!element || event.target !== element) return
    event.preventDefault()
    // «Back» on Android sends no Escape key, which is what an open menu listens to.
    const menu = element.querySelector<HTMLElement>(OPEN_MENU)
    const next = menu ? () => (menu.focus(), menu.click()) : dismiss
    if (event.cancelable || (!menu && !hasTyped())) return void next()
    // Chrome closes the dialog whatever we say when «Back» is repeated without touching the page
    // in between. Its form is still there: it comes back, and then asks.
    const focused = lastFocused
    element.addEventListener(
      'close',
      () => {
        // It never left the screen: it must not slide in again.
        element.style.animation = 'none'
        element.showModal()
        element.addEventListener('close', () => (element.style.animation = ''), { once: true })
        lastFocused = focused
        next()
      },
      { once: true },
    )
  }

  /** Nothing typed yet: the sheet just opened or closed, or what was typed is saved. */
  function reset(): void {
    touched = new Set()
    lastFocused = null
    asking.value = false
  }

  // Not in the template: Vue stamps an event with the time of the first of its handlers to see it,
  // and one on the way down would make it skip a button put on the page in that same instant.
  onMounted(() => {
    const element = dialog.value
    if (!element) return
    // On the way down: a chosen option may take its button off the page.
    element.addEventListener('input', onInput, true)
    element.addEventListener('change', onInput, true)
    element.addEventListener('click', onClick, true)
    element.addEventListener('focusin', onFocusin)
    element.addEventListener('cancel', onCancel)
  })

  return { asking, dismiss, reset }
}
