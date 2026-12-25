import { ref, shallowRef, watch } from 'vue'

import type { OpeningBefore } from '../domain/investment/opening'
import type { InvestmentSide, PendingMovement } from '../scripts/types'

/** What an investment opened from an asset starts with: its operation and the asset's last one. */
export interface InvestmentEntryPreset {
  side: InvestmentSide
  symbol: string
  units?: number
  /** The instrument `symbol` stands for: two markets can share it. */
  instrumentId?: string
  /** An opening whose titles are those held before then: it says so and proposes its date. */
  before?: OpeningBefore
  categoryId: string | null
  accountId?: string
  /** The investment account the asset is: where the operation lands. */
  destinationAccountId?: string
  currency?: string
}

/**
 * Whether the entry sheet (the «Apuntar» sheet, DESIGN.md
 * «Hoja / panel de alta») is open, and what it holds: nothing for a new
 * movement, or the pending movement it edits and confirms. Module-level so the
 * islands that open it (the FAB, the sidebar button, «Por confirmar») and the
 * sheet itself share one state, whatever Vue app each is mounted in.
 */
const open = ref(false)
const pending = shallowRef<PendingMovement | null>(null)
const investmentPreset = shallowRef<InvestmentEntryPreset | null>(null)
/** Which opening of the sheet this is. */
let opening = 0
let returnFocusTo: HTMLElement | null = null
/** Where the focus goes when what opened the sheet is gone by the time it closes. */
let focusFallback: (() => HTMLElement | null) | null = null

watch(open, (isOpen) => isOpen && (opening += 1), { flush: 'sync' })

export function useEntrySheet() {
  return {
    open,
    /** The pending movement being edited, or null for a new movement. */
    pending,
    /** The asset and operation an investment opened from Comprar / Vender starts with. */
    investmentPreset,
    openEntrySheet(source?: MouseEvent | HTMLElement): void {
      pending.value = null
      investmentPreset.value = null
      focusFallback = null
      const trigger = source instanceof HTMLElement ? source : source?.currentTarget
      returnFocusTo = trigger instanceof HTMLElement ? trigger : null
      open.value = true
    },
    /** Opens the sheet on an operation of one asset, already filled in. */
    openInvestmentEntry(
      preset: InvestmentEntryPreset,
      event?: MouseEvent,
      fallback?: () => HTMLElement | null,
    ): void {
      focusFallback = fallback ?? null
      pending.value = null
      investmentPreset.value = preset
      returnFocusTo = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
      open.value = true
    },
    /**
     * Opens the sheet on a copy of a pending movement, to change it and confirm
     * it in one step. `returnTo` gets the focus back on close when what was
     * pressed goes away with the sheet opening (a row in a closing panel).
     */
    openPendingEdit(item: PendingMovement, returnTo?: HTMLElement | null): void {
      pending.value = { ...item }
      focusFallback = null
      investmentPreset.value = null
      returnFocusTo = returnTo ?? null
      open.value = true
    },
    closeEntrySheet(): void {
      open.value = false
    },
    /** Tells whether the sheet open now is still on screen: not closed, nor opened again. */
    trackOpening(): () => boolean {
      const tracked = opening
      return () => open.value && opening === tracked
    },
    /** The element that takes the focus when the one that opened the sheet is gone. */
    takeFocusFallback(): HTMLElement | null {
      const element = focusFallback?.() ?? null
      focusFallback = null
      return element
    },
    /** Hands over, once, the element that should take the focus back on close. */
    takeReturnFocus(): HTMLElement | null {
      const element = returnFocusTo
      returnFocusTo = null
      return element
    },
  }
}
