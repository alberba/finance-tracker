import { observeReportOutcome } from '../lib/client/report-observations'
import { Effect } from 'effect'
import { defineStore } from 'pinia'
import { computed, shallowRef, watch } from 'vue'

import { useToast } from '../composables/useToast'
import {
  buildStockEventsTransactionPayload,
  changesWhatStockEventsKeeps,
  resolveStockEventsSymbol,
  type MovementChange,
} from '../domain/stockevents/transaction-payload'
import {
  findMapping,
  findSyncedMapping,
  isCoin,
  tickerHolder,
} from '../domain/stockevents/symbol-mapping'
import { proposeTicker } from '../domain/stockevents/proposed-ticker'
import { ApiClientError } from '../lib/client/api-error'
import { runClientHttp } from '../lib/client/runtime'
import {
  checkStockEventsSymbols,
  createStockEventsTransaction,
  fetchStockEventsCredentialStatus,
  fetchStockEventsWatchlists,
  fetchUndelivered,
  removeStockEventsCredential,
  retryUndelivered,
  saveStockEventsCredential,
  type StockEventsCredentialStatus,
  type StockEventsWatchlist,
} from '../services/stockevents-api'
import { isDemoMode } from '../scripts/demo-mode'
import type { Instrument, StockEventsSymbolMapping, Transaction } from '../domain/model'
import { baseCurrencyOf } from '../domain/investment/exchange-rates'
import { isTrade } from '../domain/transactions/movement-types'
import { categoryNameOf } from '../domain/categories/categories'
import { syncSettingsUpdate } from '../lib/client/command-mapping'
import { newId } from '../lib/ids'
import {
  publishMappingCreate,
  publishMappingRemove,
  publishMappingUpdate,
} from '../lib/client/stockevents-mapping-write'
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
}

export interface StockEventsSyncOptions {
  /** Overrides `settings.tradesToCash` for this one movement. */
  toCash?: boolean
  /** The recurring occurrence it confirms: the server may have imported it already. */
  occurrenceId?: string
}

/**
 * Outcome of a single movement sync attempt: `skipped` means nothing was
 * sent (no mapping, no valid payload, or the server had already sent it) and `failed` means
 * Stock Events rejected the request.
 */
export type StockEventsSyncResult = 'synced' | 'skipped' | 'failed'

/** Where an asset is sent. */
export interface StockEventsAssetConfig {
  /** Null when it is not sent. */
  watchlistId: string | null
  ticker: string
}

/** `message` says why not, to show by the field; without it, a toast has already said it. */
export type StockEventsOutcome = { ok: true } | { ok: false; message?: string }

/** Why there is no connection: the key is no longer good, or nobody answers. */
export type StockEventsConnectionError = 'key-rejected' | 'unreachable'

/** The server tells apart a request Stock Events refused (422) from one it could not make. */
function isKeyRejection(error: unknown): boolean {
  return error instanceof ApiClientError && (error.status === 400 || error.status === 422)
}

export const useStockEventsStore = defineStore('stockEvents', () => {
  const financialStateStore = useFinancialStateStore()
  const { showToast } = useToast()

  const watchlists = shallowRef<StockEventsWatchlist[]>([])
  /** The lists are those of the saved key; until then, none of them is known to be missing. */
  const watchlistsLoaded = shallowRef(false)
  const isLoadingWatchlists = shallowRef(false)
  /** Whether there is a key is known: until then, «not configured» says nothing. */
  const credentialLoaded = shallowRef(false)
  const credentialConfigured = shallowRef(false)
  /** The saved key as the server masks it. Only in memory: never in the State or the local copy. */
  const maskedApiKey = shallowRef('')
  const isSavingCredential = shallowRef(false)
  /** Trades that have not reached Stock Events. */
  const undelivered = shallowRef(0)
  const connectionError = shallowRef<StockEventsConnectionError | null>(null)
  let credentialInitialization: Promise<void> | null = null
  // Goes up when the user leaves: an answer asked for before is not the next one's.
  let credentialSession = 0
  // Goes up when the key changes: the lists asked for with the one before are not its own.
  let watchlistsRequest = 0

  const syncStore = useSyncStore()
  watch(
    () => syncStore.userId,
    (_, leaving) => {
      if (!leaving) return
      credentialSession += 1
      credentialConfigured.value = false
      maskedApiKey.value = ''
      credentialLoaded.value = false
      credentialInitialization = null
      undelivered.value = 0
      forgetWatchlists()
    },
    { flush: 'sync' },
  )

  function showCredential(status: StockEventsCredentialStatus): void {
    credentialConfigured.value = status.configured
    maskedApiKey.value = status.maskedKey
    credentialLoaded.value = true
  }

  function forgetWatchlists(): void {
    watchlistsRequest += 1
    watchlists.value = []
    watchlistsLoaded.value = false
    isLoadingWatchlists.value = false
    connectionError.value = null
  }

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
      }))
    })
  })

  async function initializeCredential(): Promise<void> {
    if (credentialLoaded.value || isDemoMode()) return
    if (credentialInitialization) return credentialInitialization

    const session = credentialSession
    // A key saved while asking is newer than the answer.
    const outdated = () => session !== credentialSession || credentialLoaded.value
    credentialInitialization = (async () => {
      try {
        const status = await runClientHttp(fetchStockEventsCredentialStatus())
        if (outdated()) return
        showCredential(status)
        connectionError.value = null
        if (settings.value.apiKey) {
          financialStateStore.commitState((draft) => {
            draft.stockEvents.apiKey = ''
          })
        }
      } catch {
        if (outdated()) return
        connectionError.value = 'unreachable'
      } finally {
        if (session === credentialSession) credentialInitialization = null
      }
    })()

    return credentialInitialization
  }

  /**
   * Saves a new key and asks for its lists. The first one also turns the sending on, which is what
   * connecting is for. A blank one changes nothing.
   */
  async function saveApiKey(value: string): Promise<StockEventsOutcome> {
    if (!value.trim()) return { ok: false, message: 'Pega la clave de Stock Events.' }
    const first = !credentialConfigured.value
    const outcome = await writeCredential(saveStockEventsCredential(value))
    if (!outcome.ok) return outcome
    showToast('Clave de Stock Events guardada.')
    void loadWatchlists()
    void (undelivered.value ? resendUndelivered() : loadUndelivered())
    if (first && !settings.value.enabled) await setEnabled(true)
    return outcome
  }

  async function removeApiKey(): Promise<StockEventsOutcome> {
    const outcome = await writeCredential(removeStockEventsCredential())
    showToast(outcome.ok ? 'Clave de Stock Events quitada.' : (outcome.message ?? ''))
    return outcome.ok ? outcome : { ok: false }
  }

  async function writeCredential(
    write: ReturnType<typeof saveStockEventsCredential>,
  ): Promise<StockEventsOutcome> {
    if (isSavingCredential.value) return { ok: false }
    isSavingCredential.value = true
    const session = credentialSession
    try {
      const status = await runClientHttp(write)
      if (session !== credentialSession) return { ok: false }
      forgetWatchlists()
      showCredential(status)
      financialStateStore.commitState((draft) => {
        draft.stockEvents.apiKey = ''
      })
      observeReportOutcome('settings', 'settings-saved', 'connections')
      return { ok: true }
    } catch (error) {
      observeReportOutcome('settings', 'settings-rejected', 'connections')
      const message = error instanceof Error ? error.message : 'No se ha podido guardar la clave.'
      return { ok: false, message }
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

  function setImportedTrades(importedTrades: boolean): Promise<boolean> {
    financialStateStore.commitState((draft) => {
      draft.stockEvents.importedTrades = importedTrades
    })
    return confirmOptions({ stockeventsImportedTrades: importedTrades })
  }

  /** Keeps the last count if it cannot be asked: the page already tells when nobody answers. */
  async function readUndelivered(request: ReturnType<typeof fetchUndelivered>): Promise<boolean> {
    const session = credentialSession
    try {
      const count = await runClientHttp(request)
      if (session === credentialSession) undelivered.value = count
      return true
    } catch {
      return false
    }
  }

  async function loadUndelivered(): Promise<void> {
    if (credentialConfigured.value) await readUndelivered(fetchUndelivered())
  }

  async function resendUndelivered(): Promise<void> {
    if (await readUndelivered(retryUndelivered())) return
    showToast('No se pudo reintentar. Inténtalo de nuevo.')
  }

  /** Those already loaded stay while they are asked for again, and if that fails. */
  async function loadWatchlists(): Promise<void> {
    if (!credentialConfigured.value || isLoadingWatchlists.value) return
    const request = ++watchlistsRequest
    isLoadingWatchlists.value = true
    try {
      const loaded = await runClientHttp(fetchStockEventsWatchlists())
      if (request !== watchlistsRequest) return
      watchlists.value = loaded
      watchlistsLoaded.value = true
      connectionError.value = null
    } catch (error) {
      if (request !== watchlistsRequest) return
      connectionError.value = isKeyRejection(error) ? 'key-rejected' : 'unreachable'
    } finally {
      if (request === watchlistsRequest) isLoadingWatchlists.value = false
    }
  }

  /** Asks for the key, its lists and what has not been sent: on opening Configuración, and to try again. */
  async function loadConnection(): Promise<void> {
    await initializeCredential()
    await Promise.all([loadWatchlists(), loadUndelivered()])
  }

  function instrumentById(id: string | undefined): Instrument | undefined {
    return financialStateStore.state.instruments.find((instrument) => instrument.id === id)
  }

  function mappingOf({ id, symbol }: Instrument): StockEventsSymbolMapping | null {
    const { instruments } = financialStateStore.state
    return findMapping(settings.value.symbolMappings, instruments, { symbol, instrumentId: id })
  }

  /** What an asset has saved; without anything, it is not sent and its ticker is a proposal. */
  function assetConfig(instrumentId: string): StockEventsAssetConfig | null {
    const instrument = instrumentById(instrumentId)
    if (!instrument) return null
    const mapping = mappingOf(instrument)
    return {
      watchlistId: (mapping?.sync && mapping.watchlistId) || null,
      ticker: mapping
        ? resolveStockEventsSymbol(instrument.symbol, mapping.targetSymbol, isCoin(instrument))
        : proposeTicker(instrument),
    }
  }

  /** Asks Stock Events whether it knows a ticker in a list. Nothing of the answer is kept. */
  async function checkTicker(ticker: string, watchlistId: string): Promise<StockEventsOutcome> {
    const symbol = ticker.trim().toUpperCase()
    try {
      const [result] = await runClientHttp(checkStockEventsSymbols([{ symbol, watchlistId }]))
      if (result?.status === 'in-watchlist' || result?.status === 'detected') return { ok: true }
      if (result?.status === 'not-detected') {
        return { ok: false, message: `Stock Events no reconoce el ticker ${symbol}.` }
      }
      return { ok: false, message: notChecked(result?.message) }
    } catch (error) {
      return { ok: false, message: notChecked(error instanceof Error ? error.message : '') }
    }
  }

  function notChecked(reason = ''): string {
    const why = reason.trim().replace(/\.$/, '')
    return `No se ha podido comprobar el ticker${why && `: ${why}`}. No se ha guardado.`
  }

  function tickerTaken(instrumentId: string, ticker: string): string | null {
    const { instruments } = financialStateStore.state
    const { usedBy } =
      tickerHolder(settings.value.symbolMappings, instruments, ticker, instrumentId) ?? {}
    // The same mapping can serve both while it names none: then this asset takes it.
    const own = instrumentById(instrumentId)
    if (!usedBy || (own && mappingOf(own)?.symbol === ticker)) return null
    const market = usedBy.market ? ` (${usedBy.market})` : ''
    return `El ticker ${ticker} ya lo usa ${usedBy.symbol}${market}. Cámbialo allí primero.`
  }

  /**
   * Saves the list and ticker of an asset, in its mapping or in a new one. A new ticker or list is
   * asked to Stock Events first, and is not saved unless it knows it. Without a list it is not
   * sent and keeps its ticker, which is checked when it is given one.
   */
  async function saveAssetConfig({
    instrumentId,
    watchlistId,
    ticker,
  }: StockEventsAssetConfig & { instrumentId: string }): Promise<StockEventsOutcome> {
    const instrument = instrumentById(instrumentId)
    if (!instrument) return { ok: false, message: 'Ese activo ya no existe.' }
    if (!ticker.trim()) return { ok: false, message: 'Escribe el ticker de Stock Events.' }
    const target = resolveStockEventsSymbol(instrument.symbol, ticker, isCoin(instrument))
    const taken = tickerTaken(instrumentId, target)
    if (taken) return { ok: false, message: taken }

    const saved = assetConfig(instrumentId)
    if (watchlistId && (saved?.watchlistId !== watchlistId || saved.ticker !== target)) {
      const session = credentialSession
      const checked = await checkTicker(target, watchlistId)
      if (session !== credentialSession) return { ok: false }
      if (!checked.ok) return checked
      // Another device's changes may have arrived meanwhile.
      if (!instrumentById(instrumentId)) return { ok: false, message: 'Ese activo ya no existe.' }
      const takenMeanwhile = tickerTaken(instrumentId, target)
      if (takenMeanwhile) return { ok: false, message: takenMeanwhile }
    }
    return { ok: await writeMapping(instrumentId, watchlistId, target) }
  }

  /** Shows the mapping of an asset as configured and queues it. */
  async function writeMapping(
    instrumentId: string,
    watchlistId: string | null,
    ticker: string,
  ): Promise<boolean> {
    const { instruments } = financialStateStore.state
    const instrument = instrumentById(instrumentId)
    const own = instrument ? mappingOf(instrument) : null
    const holderOf = (symbol: string) =>
      tickerHolder(settings.value.symbolMappings, instruments, symbol, instrumentId)
    const holder = holderOf(ticker)
    // One that also serves another asset stays as that one's when this takes another ticker.
    const shared = own && own.symbol !== ticker && holderOf(own.symbol)?.usedBy
    // A mapping no asset uses may hold the ticker: it is taken over, or makes room for this one's.
    const known = (shared ? null : own) ?? holder?.mapping
    const unused = holder && holder.mapping !== known ? holder.mapping : undefined
    const id = known?.id ?? newId()
    const config = {
      instrumentId,
      symbol: ticker,
      targetSymbol: ticker,
      sync: watchlistId !== null,
      watchlistId: watchlistId ?? '',
    }
    financialStateStore.commitState((draft) => {
      const { stockEvents } = draft
      const mappings = stockEvents.symbolMappings.filter((item) => item.id !== unused?.id)
      stockEvents.symbolMappings = known
        ? mappings.map((item) => (item.id === id ? { ...item, ...config } : item))
        : [...mappings, { id, hidden: false, ...config }]
    })
    const publication = known ? publishMappingUpdate(known) : publishMappingCreate(id)
    // First the one that leaves: the server refuses a ticker two mappings hold.
    const inOrder = unused
      ? Effect.flatMap(publishMappingRemove(unused), (removed) =>
          removed ? publication : Effect.succeed(false),
        )
      : publication
    const ids = unused ? [unused.id, id] : [id]
    return confirmSaved(syncStore.publishShown('symbolMappings', ids, inOrder, false), {
      failed: 'No se pudo guardar. Inténtalo de nuevo.',
    })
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
    const instrument = instrumentById(tx.instrumentId)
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
      instrument
        ? isCoin(instrument)
        : symbolRows.value.some((row) => row.symbol === symbol && row.isCrypto),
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
      const created = await runClientHttp(
        createStockEventsTransaction(payload, {
          movementId: tx.id,
          occurrenceId: options.occurrenceId,
        }),
      )
      if (!created) return 'skipped'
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
    credentialLoaded,
    credentialConfigured,
    maskedApiKey,
    isSavingCredential,
    isConnected,
    watchlists,
    watchlistsLoaded,
    watchlistName,
    isLoadingWatchlists,
    connectionError,
    symbolRows,
    canSyncSymbol,
    initializeCredential,
    saveApiKey,
    removeApiKey,
    setEnabled,
    setTradesToCash,
    setImportedTrades,
    undelivered,
    resendUndelivered,
    loadWatchlists,
    loadConnection,
    assetConfig,
    checkTicker,
    saveAssetConfig,
    syncMovement,
    prepareReminder,
    withReminder,
  }
})
