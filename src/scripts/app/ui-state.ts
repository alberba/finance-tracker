import type { SectionId } from '../../config/app-sections'
import type { SortDirection, TxSortColumn, RegistryFilters } from '../../domain/transactions/registry'
import type { Month } from '../../lib/month'

export type TransactionsSubTab = 'registry' | 'subscriptions'

export interface UiState {
  activeSection: SectionId
  /** Year the Movimientos registry shows. */
  txYear: number
  /** Month of that year the ink band shows. */
  txFilterMonth: Month
  txSort: {
    column: TxSortColumn
    direction: SortDirection
  }
  txSelectedIds: string[]
  txFilters: RegistryFilters
  txTab: TransactionsSubTab
  snapshotMonth: Month
  investmentMonth: Month
  investmentReturnMode: 'simple' | 'twr'
}
