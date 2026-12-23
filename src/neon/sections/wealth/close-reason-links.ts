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

/** Whether there is somewhere to solve it: a price in doubt is asked for again by itself. */
export function hasSolution(reason: CloseReason): boolean {
  return reason.kind !== 'unconfirmed-price'
}

/** Takes what an account lacks to where it is solved (#703). */
export function useCloseReasonLinks() {
  const financialStateStore = useFinancialStateStore()
  const { openInvestmentEntry } = useEntrySheet()
  const { request: requestMovements } = useMovementSetRequest()
  const { request: requestPriceSource } = usePriceSourceRequest()
  const { navigateTo } = useSectionNavigation()

  function openOpening(accountId: string, instrumentId: string | null, event: MouseEvent): void {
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
        ...operationDefaults(state, account, last),
      },
      event,
    )
  }

  function solve(accountId: string, reason: CloseReason, event: MouseEvent): void {
    switch (reason.kind) {
      case 'missing-opening':
        openOpening(accountId, reason.instrumentId, event)
        break
      case 'missing-units':
        requestMovements({ ids: reason.movementIds, label: closeReasonText(reason) })
        navigateTo('transactions')
        break
      case 'split':
        requestMovements({ ids: reason.movementIds, label: `Operaciones de ${reason.symbol}` })
        navigateTo('transactions')
        break
      case 'no-price-source':
        requestPriceSource({ accountId, instrumentId: reason.instrumentId })
        navigateTo('settings')
        break
      case 'unconfirmed-price':
        break
    }
  }

  return { solve }
}
