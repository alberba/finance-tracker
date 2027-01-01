import type { StockEventsAssetRow } from '../../../domain/stockevents/asset-rows'
import type { StockEventsConnectionError } from '../../../stores/stockevents'

// What the page of Stock Events says; its components only paint it.

/** A field of the page: what goes in it is a key or a ticker, written in mono. */
export const MONO_FIELD =
  'border-ctrl-line bg-panel text-text rounded-field outline-accent aria-invalid:border-loss px-group box-border min-h-[46px] w-full min-w-0 border font-mono text-[16px] font-bold placeholder:text-muted placeholder:font-normal focus-visible:outline-2 focus-visible:outline-offset-2'

/** What is known of the lists of Stock Events. */
export interface KnownLists {
  loaded: boolean
  nameOf: (id: string) => string
}

/** Its list is no longer in Stock Events. */
export const lostList = (watchlistId: string | null, lists: KnownLists): boolean =>
  watchlistId !== null && lists.loaded && !lists.nameOf(watchlistId)

/** The list of a row. Until the lists are known, a sent asset only says that it is. */
export function listLabel(watchlistId: string | null, lists: KnownLists): string {
  if (watchlistId === null) return 'No se envía'
  return lists.nameOf(watchlistId) || (lists.loaded ? 'Lista no encontrada' : 'Se envía')
}

export interface StockEventsStatus {
  /** The state, in bold; empty while it is not known. */
  lead: string
  text: string
  /** Something is wrong, and what solves it. */
  action?: 'retry' | 'change-key' | 'resend'
}

/** The sentence under the title: how the connection is and what it sends. */
export function connectionStatus({
  error,
  ready,
  enabled,
  undelivered,
  assets,
  lists,
}: {
  error: StockEventsConnectionError | null
  /** The key and its lists have been asked for, and answered. */
  ready: boolean
  enabled: boolean
  /** Trades that have not got there. */
  undelivered: number
  assets: readonly Pick<StockEventsAssetRow, 'watchlistId'>[]
  lists: KnownLists
}): StockEventsStatus {
  if (error === 'key-rejected') {
    return {
      lead: 'Stock Events no acepta la clave.',
      text: 'Cámbiala para que tus compras y ventas vuelvan a llegar allí.',
      action: 'change-key',
    }
  }
  if (error) {
    return {
      lead: 'Stock Events no responde.',
      text: 'Las compras y ventas que apuntes ahora no llegarán allí.',
      action: 'retry',
    }
  }
  if (!ready) return { lead: '', text: 'Conectando con Stock Events…' }
  if (!enabled) return { lead: 'En pausa.', text: 'No se envía ninguna compra ni venta.' }
  if (undelivered) {
    return {
      lead:
        undelivered === 1
          ? '1\u00a0compra o venta no ha llegado a Stock Events.'
          : `${undelivered}\u00a0compras o ventas no han llegado a Stock Events.`,
      text: '',
      action: 'resend',
    }
  }
  const sent = assets.filter(
    ({ watchlistId }) => watchlistId !== null && !lostList(watchlistId, lists),
  ).length
  if (!sent) return { lead: 'Conectado.', text: 'Todavía no se envía ningún activo.' }
  return {
    lead: 'Conectado.',
    text: `Se envían las compras y ventas de ${sent}\u00a0${sent === 1 ? 'activo' : 'activos'}.`,
  }
}
