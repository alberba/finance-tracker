const TOAST_VISIBLE_MS = 2200
/** Reading time: a message of two sentences stays longer than a short one. */
const TOAST_MS_PER_CHARACTER = 70

let toastTimer: ReturnType<typeof setTimeout> | undefined

/** Takes `message` off the screen before its time, unless another one has replaced it. */
export function hideToast(message: string): void {
  if (typeof document === 'undefined') return
  const toast = document.getElementById('toast')
  if (toast?.textContent === message) delete toast.dataset.visible
}

/**
 * Shows a short message in the shell's `#toast` (inverted surface, bottom right on
 * desktop, above the bottom bar on mobile). One toast at a time: a new
 * message replaces the current one and restarts its timer.
 */
export function showToast(message: string): void {
  if (typeof document === 'undefined') {
    return
  }
  const toast = document.getElementById('toast')
  if (!toast) {
    return
  }

  toast.textContent = message
  // `#toast` is a manual popover: showing it again puts it last in the top
  // layer, above any side panel or confirmation opened since. The reflow
  // between showing it and `data-visible` keeps the fade-in.
  delete toast.dataset.visible
  if (toast.hasAttribute('popover') && typeof toast.showPopover === 'function') {
    if (toast.matches(':popover-open')) toast.hidePopover()
    toast.showPopover()
    void toast.offsetWidth
  }
  toast.dataset.visible = ''

  clearTimeout(toastTimer)
  toastTimer = setTimeout(
    () => {
      delete toast.dataset.visible
    },
    Math.max(TOAST_VISIBLE_MS, message.length * TOAST_MS_PER_CHARACTER),
  )
}
