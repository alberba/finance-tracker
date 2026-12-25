import type { RemovalBlock } from '../../../domain/settings/removal'

/** A deletion, or another change of data, waiting for the user to confirm it in the dialog of the page. */
export interface PendingDeletion {
  title: string
  /** Absent when it cannot be removed: the dialog only explains why. */
  confirmLabel?: string
  /** What is lost, or why it cannot be removed. */
  message: string
  /** Where it is used, for whoever wants to know. */
  uses?: RemovalBlock['uses']
  run?: () => void
  /** Nothing is lost: the button is not in the colour of a deletion. */
  safe?: boolean
}

/** What the dialog says of something in use, instead of asking to remove it. */
export function blockedDeletion(name: string, block: RemovalBlock): PendingDeletion {
  return {
    title: `No se puede eliminar «${name}»`,
    message: block.permanent
      ? 'Su historial se conserva siempre.'
      : 'Cambia o elimina antes lo vinculado.',
    uses: block.uses,
  }
}

/** The confirmation that removes a recurring rule. */
export function ruleDeletion(name: string, run: () => void): PendingDeletion {
  return {
    title: `¿Eliminar la regla ${name}?`,
    confirmLabel: 'Eliminar regla',
    message: 'Los movimientos ya registrados se conservan.',
    run,
  }
}
