import { ref, watch } from 'vue'

import type { Transaction } from '../../../scripts/types'
import { useMovementsStore } from '../../../stores/movements'
import { useStockEventsStore } from '../../../stores/stockevents'

/** The notice that a movement was deleted, and its «Deshacer». */
export function useMovementUndo() {
  const movementsStore = useMovementsStore()
  const stockEventsStore = useStockEventsStore()
  const undoOpen = ref(false)
  const undoMessage = ref('')
  let deleted: Transaction | null = null

  function offer(movement: Transaction, message: string): void {
    deleted = { ...movement }
    undoMessage.value = message
    undoOpen.value = true
  }

  function offerUndo(movement: Transaction, name: string): void {
    offer(
      movement,
      stockEventsStore.withReminder(`Movimiento eliminado: ${name}`, [{ before: movement }]),
    )
  }

  /** The id of the movement that is back, or null when there was none or it was not saved. */
  async function undo(): Promise<string | null> {
    const movement = deleted
    deleted = null
    if (!movement) return null
    const id = await movementsStore.restoreTransaction(movement)
    // The notice closed with the press. A new one offers to try again, over the failure's: it tells it too.
    if (!id) offer(movement, 'No se pudo recuperar el movimiento')
    return id
  }

  watch(undoOpen, (value) => {
    if (!value) deleted = null
  })

  return { undoOpen, undoMessage, offerUndo, undo }
}
