import { computed } from 'vue'

import {
  buildAssetsViewModel,
  summarizeStockEventsSync,
  type AssetRowViewModel,
  type StockEventsSyncSummary,
} from '../domain/settings/view-model'
import { useFinancialStateStore } from '../stores/financial-state'
import { useStockEventsStore } from '../stores/stockevents'

export interface SettingsAssetRow extends AssetRowViewModel {
  sync: StockEventsSyncSummary
}

/**
 * The investment assets of Configuración joined with their Stock Events rows.
 */
export function useSettingsAssets() {
  const financialStateStore = useFinancialStateStore()
  const stockEventsStore = useStockEventsStore()

  const overview = computed(() => buildAssetsViewModel(financialStateStore.state))

  const assets = computed<SettingsAssetRow[]>(() => {
    const rowsBySymbol = new Map(stockEventsStore.symbolRows.map((row) => [row.symbol, row]))
    return overview.value.assets.map((asset) => {
      const rows = asset.symbols.flatMap((symbol) => rowsBySymbol.get(symbol) ?? [])
      return { ...asset, sync: summarizeStockEventsSync(rows) }
    })
  })

  return { assets }
}
