/** A deletion waiting for the user to confirm it in the dialog of the page. */
export interface PendingDeletion {
  title: string
  /** Absent when it cannot be removed: the dialog only explains why. */
  confirmLabel?: string
  /** What is lost, or why it cannot be removed. */
  message: string
  run?: () => void
}

/** What the dialog says of something in use, instead of asking to remove it. */
export function blockedDeletion(the: string, reason: string): PendingDeletion {
  return { title: `No se puede eliminar ${the}`, message: reason }
}

/** The confirmation that removes a recurring rule. */
export function ruleDeletion(
  row: { name: string; amount: string },
  run: () => void,
): PendingDeletion {
  return {
    title: '¿Eliminar esta regla?',
    confirmLabel: 'Eliminar regla',
    message: `${row.name}, ${row.amount}. Deja de generar pendientes; los movimientos ya registrados se mantienen. Si solo quieres detenerla, páusala.`,
    run,
  }
}
