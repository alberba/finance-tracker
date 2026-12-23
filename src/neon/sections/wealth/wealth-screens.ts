import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'

import type { SnapshotDraft } from '../../../composables/useSnapshotEdit'
import type { AccountKind } from '../../../scripts/types'
import type { EvolutionRange } from './evolution-range'

// Presentation state of Patrimonio (#435, #436): which of its two
// screens is showing, the cover or «Balance por meses», and how «Cómo ha ido»
// is drawn. The mobile composition adds its own choices: the cover's tab and
// account filter, and which half of «Balance por meses» is open. A store so the
// choices survive leaving the section and coming back, and so does what was
// written in a close and not saved (#703); nothing here is persisted.

export type WealthScreen = 'home' | 'months'
/** Mobile cover: the accounts, or how the assets are split. */
export type WealthTab = 'accounts' | 'mix'
/** Mobile «Balance por meses»: write down the month, or read every month. */
export type MonthsView = 'close' | 'history'
export type AccountFilter = 'all' | AccountKind

export const useNeonWealthScreens = defineStore('neon-wealth-screens', () => {
  const screen = ref<WealthScreen>('home')
  const range = ref<EvolutionRange>('ytd')
  const tab = ref<WealthTab>('accounts')
  const filter = ref<AccountFilter>('all')
  const monthsView = ref<MonthsView>('close')
  /** The account whose reason was followed to another section: the focus goes back to it. */
  const returnTo = ref<string | null>(null)
  const closeDraft = shallowRef<SnapshotDraft | null>(null)

  function go(next: WealthScreen, view: MonthsView = 'close'): void {
    screen.value = next
    if (next === 'months') monthsView.value = view
  }

  return { screen, range, tab, filter, monthsView, closeDraft, returnTo, go }
})
