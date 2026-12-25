import { storeToRefs } from 'pinia'

import { useEntrySheet } from '../../../composables/useEntrySheet'
import { useMovementSetRequest } from '../../../composables/useMovementSetRequest'
import { usePriceSourceRequest } from '../../../composables/usePriceSourceRequest'
import { useSectionNavigation } from '../../../composables/useSectionNavigation'
import { operationDefaults } from '../../../domain/investment/operation-defaults'
import type { CloseReason } from '../../../domain/investment/positions'
import { isTrade } from '../../../domain/transactions/movement-types'
import { accountById } from '../../../lib/accounts'
import { useFinancialStateStore } from '../../../stores/financial-state'
import { closeReasonText } from './view-model'
import { useNeonWealthScreens } from './wealth-screens'

/**
 * Whether there is somewhere to solve it: a price in doubt is asked for again by itself,
 * and a balance in no title has no one place.
 */
export function hasSolution(reason: CloseReason): boolean {
  return reason.kind !== 'unconfirmed-price' && reason.kind !== 'untitled-balance'
}

/** The field of an account in «Cerrar {mes}», where the focus goes when its reason is gone. */
export function closeFieldOf(accountId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-close-field="${CSS.escape(accountId)}"]`)
}

/** Takes what an account lacks to where it is solved (#703). */
export function useCloseReasonLinks() {
  const financialStateStore = useFinancialStateStore()
  const { openInvestmentEntry } = useEntrySheet()
  const { request: requestMovements } = useMovementSetRequest()
  const { request: requestPriceSource } = usePriceSourceRequest()
  const { navigateTo } = useSectionNavigation()
  const { returnTo } = storeToRefs(useNeonWealthScreens())

  function openOpening(
    accountId: string,
    { instrumentId, before }: Extract<CloseReason, { kind: 'missing-opening' }>,
    event: MouseEvent,
  ): void {
    const { state } = financialStateStore
    const account = accountById(state.accounts, accountId)
    if (!account) return
    const last = state.transactions
      .filter((tx) => isTrade(tx.type) && tx.destinationAccountId === accountId)
      .toSorted((a, b) => a.date.localeCompare(b.date))
      .at(-1)
    openInvestmentEntry(
      {
        side: 'opening',
        symbol: state.instruments.find(({ id }) => id === instrumentId)?.symbol ?? '',
        instrumentId: instrumentId ?? undefined,
        before,
        ...operationDefaults(state, account, last),
      },
      event,
      () => closeFieldOf(accountId),
    )
  }

  function leaveFor(section: 'transactions' | 'settings', accountId: string, hash?: string): void {
    returnTo.value = accountId
    navigateTo(section, hash)
  }

  function solve(accountId: string, reason: CloseReason, event: MouseEvent): void {
    switch (reason.kind) {
      case 'missing-opening':
        openOpening(accountId, reason, event)
        break
      case 'missing-units':
      case 'missing-instrument':
        requestMovements({ ids: reason.movementIds, label: closeReasonText(reason) })
        leaveFor('transactions', accountId)
        break
      case 'split':
        requestMovements({ ids: reason.movementIds, label: `Operaciones de ${reason.symbol}` })
        leaveFor('transactions', accountId)
        break
      case 'no-price-source':
        requestPriceSource({ accountId, instrumentId: reason.instrumentId })
        leaveFor('settings', accountId, '#activos')
        break
      case 'unconfirmed-price':
      case 'untitled-balance':
        break
    }
  }

  return { solve }
}
