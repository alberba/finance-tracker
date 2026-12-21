/**
 * Backdrop dismissal of a modal `<dialog>`. A press on the scrim has the
 * dialog itself as target, but so does a press that starts inside the content
 * and ends on the scrim: the click is dispatched on their common ancestor (the
 * dialog). Only a press that starts and ends outside the dialog's box closes
 * it, so selecting text or dragging a control out of the panel does not.
 */
function outside(dialog: HTMLDialogElement, event: MouseEvent): boolean {
  const rect = dialog.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

function onBackdrop(dialog: HTMLDialogElement, event: MouseEvent): boolean {
  return event.target === dialog && outside(dialog, event)
}

/** Wires `pointerdown`, `pointercancel` and `click` of a modal dialog to `dismiss`. */
export function createBackdropDismiss(
  dialog: () => HTMLDialogElement | null,
  dismiss: () => void,
): {
  pointerdown: (event: PointerEvent) => void
  pointercancel: () => void
  click: (event: MouseEvent) => void
} {
  let pressedOnBackdrop = false
  return {
    pointerdown(event: PointerEvent): void {
      const element = dialog()
      pressedOnBackdrop =
        element !== null &&
        event.isPrimary !== false &&
        !(event.button > 0) &&
        onBackdrop(element, event)
    },
    pointercancel(): void {
      pressedOnBackdrop = false
    },
    click(event: MouseEvent): void {
      const element = dialog()
      const close = pressedOnBackdrop && element !== null && onBackdrop(element, event)
      pressedOnBackdrop = false
      if (close) dismiss()
    },
  }
}
