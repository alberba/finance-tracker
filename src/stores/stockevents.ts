import { observeReportOutcome } from '../lib/client/report-observations'
import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'

import { useToast } from '../composables/useToast'
import {
  buildStockEventsTransactionPayload,
  changesWhatStockEventsKeeps,
  resolveStockEventsSymbol,
  type MovementChange,
} from '../domain/stockevents/transaction-payload'
import { findMapping, findSyncedMapping } from '../domain/stockevents/symbol-mapping'
import { runClientHttp } from '../lib/client/runtime'
import {
  checkStockEventsSymbols,
  createStockEventsTransaction,
  fetchStockEventsCredentialStatus,
  fetchStockEventsWatchlists,
  saveStockEventsCredential,
  type StockEventsWatchlist,
  type SymbolCheckResult,
} from '../services/stockevents-api'
import { isDemoMode } from '../scripts/demo-mode'
import type { Transaction } from '../scripts/types'
import { baseCurrencyOf } from '../domain/investment/exchange-rates'
import { isTrade } from '../domain/transactions/movement-types'
import { categoryNameOf } from '../lib/categories'
import { syncSettingsUpdate } from '../lib/client/command-mapping'
import { confirmSaved } from './confirm-saved'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

export interface StockEventsSymbolRow {
  symbol: string
  sync: boolean
  watchlistId: string
  targetSymbol: string
  hidden: boolean
  isCrypto: boolean
  checkResult: SymbolCheckResult | null
}

export interface StockEventsSyncOptions {
  /** Overrides `settings.tradesToCash` for this one movement. */
  toCash?: boolean
}

/**
 * Outcome of a single movement sync attempt: `skipped` means nothing was
 * sent (no mapping, or the movement has no valid payload) and `failed` means
 * Stock Events rejected the request.
 */
export type StockEventsSyncResult = 'synced' | 'skipped' | 'failed'

export const useStockEventsStore = defineStore('stockEvents', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const watchlists = shallowRef<StockEventsWatchlist[]>([])
  const isLoadingWatchlists = shallowRef(false)
  const isChecking = shallowRef(false)
  const credentialConfigured = shallowRef(false)
  const isSavingCredential = shallowRef(false)
  const connectionError = shallowRef('')
  const checkResults = shallowRef<Record<string, SymbolCheckResult>>({})
  let credentialInitialization: Promise<void> | null = null
  let credentialStatusLoaded = false

  const settings = computed(() => financialStateStore.state.stockEvents)

  /** Name of a loaded watchlist; empty when it is not loaded (or none). */
  function watchlistName(id: string): string {
    return watchlists.value.find((list) => list.id === id)?.name ?? ''
  }
  const isConnected = computed(() => settings.value.enabled && credentialConfigured.value)

  function syncedMappingOf(named: Pick<Transaction, 'symbol' | 'instrumentId'>) {
    return findSyncedMapping(settings.value, financialStateStore.state.instruments, named)
  }

  function canSyncSymbol(symbol: string, instrumentId?: string): boolean {
    return isConnected.value && Boolean(syncedMappingOf({ symbol, instrumentId }))
  }

  const trackedSymbols = computed(() => {
    const symbols = new Set<string>()
    financialStateStore.state.instruments.forEach((instrument) => {
      if (instrument.symbol) symbols.add(instrument.symbol.toUpperCase())
    })
    financialStateStore.state.transactions.forEach((tx) => {
      if (isTrade(tx.type) && tx.symbol) symbols.add(tx.symbol.toUpperCase())
    })
    return Array.from(symbols).sort((a, b) => a.localeCompare(b))
  })

  /** The mappings of a symbol: one for each of its markets that has its own. */
  function mappingsOf(symbol: string) {
    const { instruments } = financialStateStore.state
    const ids = instruments
      .filter((instrument) => instrument.symbol.toUpperCase() === symbol)
      .map((instrument) => instrument.id)
    const found = (ids.length ? ids : [undefined]).flatMap(
      (instrumentId) =>
        findMapping(settings.value.symbolMappings, instruments, { symbol, instrumentId }) ?? [],
    )
    return [...new Set(found)]
  }

  const symbolRows = computed<StockEventsSymbolRow[]>(() => {
    const cryptoSymbols = new Set([
      ...financialStateStore.state.instruments
        .filter((instrument) => instrument.type === 'crypto')
        .map((instrument) => instrument.symbol.toUpperCase()),
      ...financialStateStore.state.transactions
        .filter(
          (tx) =>
            isTrade(tx.type) &&
            categoryNameOf(financialStateStore.state.categories, tx.categoryId)
              .trim()
              .toLowerCase() === 'crypto',
        )
        .map((tx) => (tx.symbol || '').toUpperCase()),
    ])
    return trackedSymbols.value.flatMap((symbol) => {
      const mappings = mappingsOf(symbol)
      return (mappings.length ? mappings : [undefined]).map((mapping) => ({
        symbol,
        sync: mapping?.sync === true,
        watchlistId: mapping?.watchlistId || '',
        targetSymbol: mapping?.targetSymbol || '',
        hidden: mapping?.hidden === true,
        isCrypto: cryptoSymbols.has(symbol),
        checkResult: checkResults.value[mapping?.targetSymbol || symbol] || null,
      }))
    })
  })

  async function initializeCredential(): Promise<void> {
    if (credentialStatusLoaded || isDemoMode()) return
    if (credentialInitialization) return credentialInitialization

    credentialInitialization = (async () => {
      connectionError.value = ''
      try {
        credentialConfigured.value = await runClientHttp(fetchStockEventsCredentialStatus())
        credentialStatusLoaded = true
        if (settings.value.apiKey) {
          financialStateStore.commitState((draft) => {
            draft.stockEvents.apiKey = ''
          })
        }
      } catch (error) {
        connectionError.value =
          error instanceof Error ? error.message : 'No se pudo consultar Stock Events'
      } finally {
        credentialInitialization = null
      }
    })()

    return credentialInitialization
  }

  async function saveApiKey(value: string): Promise<void> {
    if (isSavingCredential.value) return
    isSavingCredential.value = true
    connectionError.value = ''
    try {
      credentialConfigured.value = await runClientHttp(saveStockEventsCredential(value))
      credentialStatusLoaded = true
      financialStateStore.commitState((draft) => {
        draft.stockEvents.apiKey = ''
      })
      observeReportOutcome('settings', 'settings-saved', 'connections')
      showToast(
        credentialConfigured.value
          ? 'API key de Stock Events guardada de forma segura.'
          : 'API key de Stock Events eliminada.',
      )
    } catch (error) {
      observeReportOutcome('settings', 'settings-rejected', 'connections')
      connectionError.value =
        error instanceof Error ? error.message : 'No se pudo guardar la API key de Stock Events'
    } finally {
      isSavingCredential.value = false
    }
  }

  /** Queues options the State already shows; false when they could not be. */
  function confirmOptions(
    patch: Parameters<typeof syncSettingsUpdate>[0],
    saved?: string,
  ): Promise<boolean> {
    const { stockEvents } = financialStateStore.state
    return confirmSaved(
      useSyncStore()
        .queueShownSettings({ stockEvents }, syncSettingsUpdate(patch))
        .then((queued) => queued === true),
      { saved, failed: 'No se pudo guardar. Inténtalo de nuevo.' },
    )
  }

  function setEnabled(enabled: boolean): Promise<boolean> {
    financialStateStore.commitState((draft) => {
      draft.stockEvents.enabled = enabled
    })
    return confirmOptions(
      { stockeventsEnabled: enabled },
      enabled
        ? 'Sincronización con Stock Events activada.'
        : 'Sincronización con Stock Events desactivada.',
    )
  }

  function setTradesToCash(tradesToCash: boolean): Promise<boolean> {
    financialStateStore.commitState((draft) => {
      draft.stockEvents.tradesToCash = tradesToCash
    })
    return confirmOptions({ stockeventsTradesToCash: tradesToCash })
  }

  async function loadWatchlists(): Promise<void> {
    if (!credentialConfigured.value || isLoadingWatchlists.value) return
    isLoadingWatchlists.value = true
    connectionError.value = ''
    try {
      watchlists.value = await runClientHttp(fetchStockEventsWatchlists())
    } catch (error) {
      watchlists.value = []
      connectionError.value =
        error instanceof Error ? error.message : 'No se pudo conectar con Stock Events'
    } finally {
      isLoadingWatchlists.value = false
    }
  }

  async function checkSymbols(): Promise<void> {
    if (!credentialConfigured.value || isChecking.value) return
    const rows = symbolRows.value.filter((row) => row.sync && row.watchlistId)
    const checks = rows.map((row) => ({
      symbol: resolveStockEventsSymbol(row.symbol, row.targetSymbol, row.isCrypto),
      watchlistId: row.watchlistId,
    }))
    if (!checks.length) {
      showToast('No hay símbolos con sincronización y lista asignada.')
      return
    }
    isChecking.value = true
    connectionError.value = ''
    try {
      const results = await runClientHttp(checkStockEventsSymbols(checks))
      // Results keep the request order, so index them back to the row's own ticker
      // (the checked one may carry the .CRYPTO it lacks).
      checkResults.value = Object.fromEntries(
        results.map((result, index) => [
          rows[index]?.targetSymbol || rows[index]?.symbol || result.symbol,
          result,
        ]),
      )
      const failed = results.filter(
        (result) => result.status === 'not-detected' || result.status === 'error',
      )
      showToast(
        failed.length
          ? `Comprobación completada: ${failed.length} símbolo(s) con problemas.`
          : 'Todos los símbolos se detectaron correctamente.',
      )
    } catch (error) {
      connectionError.value =
        error instanceof Error ? error.message : 'No se pudieron comprobar los símbolos'
    } finally {
      isChecking.value = false
    }
  }

  /**
   * Fire-and-forget sync of a freshly created investment movement. Never
   * blocks the local save: the result is returned to the caller (so a manual
   * resend can react to it) and failures only surface as a toast.
   *
   * A movement that resolves no synced mapping used to return silently, which
   * is how a buy could be saved locally and never reach Stock Events without
   * anyone noticing. When there is a live connection it now warns instead.
   */
  async function syncMovement(
    tx: Transaction,
    options: StockEventsSyncOptions = {},
  ): Promise<StockEventsSyncResult> {
    if (isDemoMode()) return 'skipped'
    const symbol = (tx.symbol || '').trim().toUpperCase()
    const symbolLabel = symbol || 'ese símbolo'
    const mapping = syncedMappingOf(tx)
    // What is not sent is only told to who has a key, which may not have been asked yet.
    if (!mapping && settings.value.enabled) await initializeCredential()
    if (!mapping) {
      if (isConnected.value) {
        showToast(`Stock Events: ${symbolLabel} no tiene sincronización activada o lista asignada.`)
        console.warn(
          `[stockevents] Movimiento de ${symbolLabel} no sincronizado: no tiene sincronización activada o lista asignada.`,
        )
      }
      return 'skipped'
    }
    const payload = buildStockEventsTransactionPayload(
      tx,
      mapping.watchlistId,
      baseCurrencyOf(financialStateStore.state),
      mapping.targetSymbol,
      options.toCash ?? settings.value.tradesToCash === true,
      symbolRows.value.some((row) => row.symbol === symbol && row.isCrypto),
    )
    if (!payload) {
      await initializeCredential()
      if (isConnected.value) {
        showToast(
          `Stock Events: el movimiento de ${symbolLabel} no tiene datos válidos para sincronizar.`,
        )
        console.warn(
          `[stockevents] Movimiento de ${symbolLabel} no sincronizado: no tiene datos válidos (títulos o precio).`,
        )
      }
      return 'skipped'
    }
    try {
      await runClientHttp(createStockEventsTransaction(payload))
      showToast(`Movimiento de ${payload.symbol} sincronizado con Stock Events.`)
      return 'synced'
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'No se pudo sincronizar con Stock Events'
      showToast(`Stock Events: ${message}`)
      return 'failed'
    }
  }

  /**
   * Whether there is a key is only known by asking. It is asked where a movement is about to be
   * edited or deleted, so that saving it does not wait for the network.
   */
  function prepareReminder(): void {
    if (settings.value.enabled) void initializeCredential()
  }

  /**
   * The notice of an edit or a delete, which never reach Stock Events. What was sent is not
   * recorded, so it only asks to do the same there.
   */
  function withReminder(done: string, changes: readonly MovementChange[]): string {
    const { instruments } = financialStateStore.state
    const baseCurrency = baseCurrencyOf(financialStateStore.state)
    const reminds =
      isConnected.value &&
      changes.some((change) =>
        changesWhatStockEventsKeeps(settings.value, instruments, change, baseCurrency),
      )
    return reminds ? `${done.replace(/\.$/, '')}. Hazlo también en Stock Events.` : done
  }

  return {
    settings,
    credentialConfigured,
    isSavingCredential,
    isConnected,
    watchlists,
    watchlistName,
    isLoadingWatchlists,
    isChecking,
    connectionError,
    symbolRows,
    canSyncSymbol,
    initializeCredential,
    saveApiKey,
    setEnabled,
    setTradesToCash,
    loadWatchlists,
    checkSymbols,
    syncMovement,
    prepareReminder,
    withReminder,
  }
})
