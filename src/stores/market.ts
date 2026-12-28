import { defineStore } from 'pinia'
import { computed, shallowRef, watch } from 'vue'

import { baseCurrencyOf, ratePair, type ExchangeRates } from '../domain/investment/exchange-rates'
import { useToast } from '../composables/useToast'
import { useToday } from '../composables/useToday'
import type { InvestmentToday } from '../domain/investment/investment-today'
import { buildInvestmentToday } from '../domain/investment/positions'
import {
  buildPortfolioValuation,
  foreignPriceCurrencies,
  type PortfolioValuation,
} from '../domain/investment/valuation'
import {
  findInstrumentByIdentity,
  inferInstrumentType,
  isCoinSymbol,
  marketKeyFor,
  normalizeSymbol,
  quoteSourceKey,
} from '../domain/investment/symbol-matching'
import { fetchExchangeRates, fetchMarketQuotes } from '../services/market-api'
import { runClientHttp } from '../lib/client/runtime'
import { recallRates, rememberQuotes, rememberRates } from '../lib/client/market-memory'
import type { Instrument, InstrumentType, Quote, State } from '../scripts/types'
import { todayISO } from '../scripts/utils'
import { newId } from '../lib/client/ids'
import { syncCreate, syncUpdate, syncRemove } from '../lib/client/command-mapping'
import { isReadOnlyDemoActive } from '../lib/client/demo-source'
import {
  linkInstrumentMovements,
  type InstrumentLinkAcceptance,
} from '../lib/client/instrument-link'
import { useFinancialStateStore } from './financial-state'
import { useSyncStore } from './sync'

const CLOCK_INTERVAL_MS = 60_000

export interface NewInstrumentInput {
  type: InstrumentType
  symbol: string
  quoteSymbol?: string
  market: string
  currency: string
  /** Price source; absent means the instrument has none (#622). */
  provider?: string | null
}

export const useMarketStore = defineStore('market', () => {
  const financialStateStore = useFinancialStateStore()
  const syncStore = useSyncStore()
  const instruments = computed(() => financialStateStore.state.instruments)
  const quotes = computed(() => financialStateStore.state.quotes)
  // Quotes age with time, not only with state changes: `tickClock` moves this
  // forward so a fresh quote turns stale without waiting for a new commit.
  const now = shallowRef(new Date())
  // With the day, not a minute later: a new month reads the market's value on its own date.
  watch(useToday(), tickClock)
  /** Today's rates to the base currency. A pair with no known rate is missing. */
  const fxRates = shallowRef<ExchangeRates>({})
  // The start draws the last prices this device saw: one in another currency needs its rate.
  watch(
    () => syncStore.userId,
    (userId) => {
      fxRates.value = isReadOnlyDemoActive() ? {} : recallRates(userId)
    },
    { immediate: true, flush: 'sync' },
  )
  const valuation = computed<PortfolioValuation>(() =>
    buildPortfolioValuation(financialStateStore.state, {
      now: now.value,
      fxRates: fxRates.value,
    }),
  )
  // A date, not `now`: the accounts are valued again when the day changes, not every minute.
  const today = computed(() => todayISO(now.value))
  /** What every investment account is worth today, the one figure all the sections show. */
  const investmentToday = computed<InvestmentToday>(() =>
    buildInvestmentToday(financialStateStore.state, {
      date: today.value,
      fxRates: fxRates.value,
    }),
  )
  /** The pairs the portfolio needs and has no rate for. */
  const missingRates = computed(() =>
    foreignPriceCurrencies(financialStateStore.state)
      .map((currency) => ratePair(currency, baseCurrencyOf(financialStateStore.state)))
      .filter((pair) => !fxRates.value[pair]),
  )
  const errorMessage = shallowRef<string | null>(null)
  const lastRefreshAt = shallowRef<string | null>(null)
  let refreshPromise: Promise<boolean> | null = null
  let refreshAgainRequested = false
  let configurationWrites = Promise.resolve()

  /**
   * Persists an instrument through its tracking link (#622): creation
   * carries the catalog definition (the server finds-or-creates the shared
   * catalog row by symbol + market and links it); an edit patches the
   * catalog fields — the price source lives there, once — or only `edit`,
   * what is the link's own.
   */
  function persistConfiguration(
    instrument: Instrument,
    create = false,
    edit?: Pick<Instrument, 'reviewedSplit'>,
  ): Promise<boolean> {
    const ownerId = syncStore.userId
    if (isReadOnlyDemoActive() || !ownerId) return Promise.resolve(false)
    const snapshot = structuredClone(instrument)
    const run = configurationWrites
      .then(async () => {
        if (syncStore.userId !== ownerId) return false
        const catalog: Record<string, unknown> = {
          symbol: snapshot.symbol,
          market: snapshot.market,
          type: snapshot.type,
          currency: snapshot.currency,
          provider: snapshot.provider ?? null,
          quoteSymbol: snapshot.quoteSymbol ?? null,
        }
        if (create) {
          const saved = await syncStore.runIntention(
            syncCreate('userInstrument', snapshot.trackingId ?? newId(), {
              ...catalog,
              instrumentId: snapshot.id,
            }),
            false,
          )
          if (saved === false) throw new Error('No se pudo guardar el instrumento.')
          return true
        }
        if (syncStore.userId !== ownerId) return false
        // The tracking link's id and seen version ride on the instrument
        // (#624); without a tracking id there is no link row to patch.
        if (!snapshot.trackingId) throw new Error('No se pudo guardar la cotización.')
        const saved = await syncStore.runIntention(
          syncUpdate('userInstrument', snapshot.trackingId, edit ?? catalog, snapshot.version),
          false,
        )
        if (saved === false) throw new Error('No se pudo guardar la cotización.')
        return true
      })
      .catch((error) => {
        const message = error instanceof Error ? error.message : 'No se pudo guardar la cotización.'
        errorMessage.value = message
        useToast().showToast(message)
        return false
      })
    configurationWrites = run.then(() => undefined)
    return run
  }

  /** Saves an instrument the State already shows; if it cannot, the user sees again what is saved. */
  async function confirmConfiguration(instrument: Instrument, create = false): Promise<boolean> {
    // The demo keeps its instruments in memory.
    if (isReadOnlyDemoActive()) return true
    const saved = await syncStore.queueShown('instruments', [instrument.id], () =>
      persistConfiguration(instrument, create),
    )
    if (!saved) await syncStore.repaintSaved()
    return saved
  }

  /** Commits a new instrument locally without queueing it yet; the caller persists it. */
  function addInstrumentLocal(input: NewInstrumentInput): Instrument | null {
    const symbol = normalizeSymbol(input.symbol)
    if (!symbol) return null
    const market = marketKeyFor(input.market, input.type)
    const existing = instruments.value.find(
      (instrument) =>
        normalizeSymbol(instrument.symbol) === symbol &&
        marketKeyFor(instrument.market, instrument.type) === market,
    )
    if (existing) return existing
    const id = newId()
    const provider = input.provider?.trim().toLowerCase() || null
    financialStateStore.commitState((draft) => {
      draft.instruments.push({
        id,
        type: input.type,
        symbol,
        ...(input.quoteSymbol?.trim()
          ? { quoteSymbol: input.quoteSymbol.trim().toUpperCase() }
          : {}),
        market,
        currency: input.currency.trim().toUpperCase().slice(0, 3) || draft.currency,
        ...(provider ? { provider } : {}),
        active: true,
        // The link's identity from the start: an edit can follow before the server answers.
        trackingId: newId(),
      })
    })
    return instruments.value.find((instrument) => instrument.id === id) ?? null
  }

  /** False when it has no symbol or could not be saved; one that already exists is left as it is. */
  async function addInstrument(input: NewInstrumentInput): Promise<boolean> {
    const existing = findInstrumentByIdentity(
      instruments.value,
      input.symbol,
      input.market,
      input.type,
    )
    const added = addInstrumentLocal(input)
    if (!added) return false
    if (existing && existing.id === added.id) return true
    return confirmConfiguration(added, true)
  }

  /**
   * The instrument a typed symbol names, creating it (catalog + tracking
   * link, no provider consulted) when it does not exist yet (#622). The
   * create is queued before the caller publishes anything that references
   * the returned catalog id.
   */
  async function ensureInstrument(input: {
    symbol: string
    market?: string | null
    type?: InstrumentType | null
    currency: string
    provider?: string | null
    quoteSymbol?: string | null
  }): Promise<Instrument | null> {
    const symbol = normalizeSymbol(input.symbol)
    if (!symbol) return null
    const existing = findInstrumentByIdentity(instruments.value, symbol, input.market, input.type)
    if (existing) return instruments.value.find((item) => item.id === existing.id) ?? null
    const type = input.type ?? inferInstrumentType(symbol)
    const added = addInstrumentLocal({
      type,
      symbol,
      market: input.market ?? '',
      currency: input.currency,
      provider: input.provider,
      quoteSymbol: input.quoteSymbol ?? undefined,
    })
    if (!added) return null
    await syncStore.queueShown('instruments', [added.id], () => persistConfiguration(added, true))
    return added
  }

  /**
   * Points the instrument at another provider ticker (`VWCE.DE`, an ISIN…);
   * its visible symbol, which movements match, stays. False when it was not saved.
   */
  async function setQuoteTicker(id: string, ticker: string): Promise<boolean> {
    const quoteSymbol = ticker.trim().toUpperCase()
    const current = instruments.value.find((instrument) => instrument.id === id)
    if (!quoteSymbol || !current) return false
    // Without a source, its own symbol is already a change: it starts to be quoted by it.
    if (current.provider && (current.quoteSymbol || current.symbol) === quoteSymbol) return true
    financialStateStore.commitState((draft) => {
      const instrument = draft.instruments.find((item) => item.id === id)
      if (!instrument) return
      instrument.quoteSymbol = quoteSymbol
      instrument.type = inferInstrumentType(quoteSymbol)
      instrument.provider = 'yahoo'
      delete draft.quotes[id]
    })
    const updated = instruments.value.find((instrument) => instrument.id === id)
    return updated ? confirmConfiguration(updated) : false
  }

  /**
   * Gives an instrument with an operation and no source the one «Añadir activo» gives, once
   * it answers. A price in another currency is likely another listing of the symbol, and a
   * coin by its bare symbol is another security in Yahoo: those are left for their owner.
   */
  async function adoptPriceSource(id: string): Promise<void> {
    const instrument = instruments.value.find((item) => item.id === id)
    if (!instrument || instrument.provider || isCoinSymbol(instrument.symbol)) return
    const { symbol, market, type, currency } = instrument
    const quoted = await runClientHttp(
      fetchMarketQuotes([{ ...instrument, provider: 'yahoo' }], {}),
    ).catch((): Record<string, Quote> => ({}))
    const quote = quoted[id]
    if (!quote || quote.status === 'unavailable' || quote.currency !== currency) return
    // Its id is the catalog's once the server answers: another one may have it already.
    const { id: catalogId } =
      findInstrumentByIdentity(instruments.value, symbol, market, type) ?? {}
    const current = instruments.value.find((item) => item.id === catalogId)
    if (!current || current.provider) return
    // Asked for as a create: the catalog is everyone's, and the server only fills a source
    // the row lacks. An edit would replace the one somebody else has just chosen.
    const saved = await persistConfiguration(
      { ...current, provider: 'yahoo', trackingId: newId() },
      true,
    )
    if (!saved) return
    await syncStore.syncNow()
    await refreshQuotes(true)
  }

  /** Leaves the instrument with no price source (#622): valued at its last operation. False when it was not saved. */
  async function clearQuoteTicker(id: string): Promise<boolean> {
    const current = instruments.value.find((instrument) => instrument.id === id)
    if (!current) return false
    if (!current.quoteSymbol && !current.provider) return true
    financialStateStore.commitState((draft) => {
      const instrument = draft.instruments.find((item) => item.id === id)
      if (!instrument) return
      delete instrument.quoteSymbol
      delete instrument.provider
      delete draft.quotes[id]
    })
    const updated = instruments.value.find((instrument) => instrument.id === id)
    return updated ? confirmConfiguration(updated) : false
  }

  /** Its owner has checked the titles after the split of that day: it, and any before, stop warning. */
  async function reviewSplit(id: string, day: string): Promise<boolean> {
    financialStateStore.commitState((draft) => {
      const instrument = draft.instruments.find((item) => item.id === id)
      if (instrument) instrument.reviewedSplit = day
    })
    const updated = instruments.value.find((instrument) => instrument.id === id)
    if (!updated) return false
    if (isReadOnlyDemoActive()) return true
    const saved = await syncStore.queueShown('instruments', [id], () =>
      persistConfiguration(updated, false, { reviewedSplit: day }),
    )
    if (!saved) await syncStore.repaintSaved()
    return saved
  }

  function removeInstrument(id: string): void {
    const ownerId = syncStore.userId
    const instrument = instruments.value.find((item) => item.id === id)
    financialStateStore.commitState((draft) => {
      draft.instruments = draft.instruments.filter((instrument) => instrument.id !== id)
      delete draft.quotes[id]
    })
    configurationWrites = configurationWrites
      .then(async () => {
        if (!ownerId || syncStore.userId !== ownerId) return
        await syncStore.runIntention(
          syncRemove('userInstrument', instrument?.trackingId ?? id, instrument?.version),
          false,
        )
      })
      .catch((error) => {
        errorMessage.value = String(error)
      })
  }

  function tickClock(): void {
    now.value = new Date()
  }

  // One shared clock however many views keep quotes live: the first starts
  // it, the last to stop clears it.
  let clockUsers = 0
  let clock: ReturnType<typeof setInterval> | undefined

  function startClock(): () => void {
    clockUsers += 1
    if (clockUsers === 1) clock = setInterval(tickClock, CLOCK_INTERVAL_MS)
    let stopped = false
    return () => {
      if (stopped) return
      stopped = true
      clockUsers -= 1
      if (clockUsers === 0) clearInterval(clock)
    }
  }

  async function refreshQuotes(force = false): Promise<boolean> {
    if (refreshPromise) {
      if (force) refreshAgainRequested = true
      return refreshPromise
    }
    if (!force && lastRefreshAt.value && Date.now() - Date.parse(lastRefreshAt.value) < 60_000) {
      // The quotes are recent, but a price may have come in another currency since.
      await refreshMissingRates()
      return true
    }
    refreshPromise = (async () => {
      let result: boolean
      do {
        refreshAgainRequested = false
        result = await executeRefresh()
      } while (refreshAgainRequested)
      return result
    })()
    try {
      return await refreshPromise
    } finally {
      refreshPromise = null
    }
  }

  async function executeRefresh(): Promise<boolean> {
    if (!instruments.value.length) return true
    errorMessage.value = null
    try {
      const requested = instruments.value
      const sources = new Map(
        requested.map((instrument) => [instrument.id, quoteSourceKey(instrument)]),
      )
      const response = await runClientHttp(fetchMarketQuotes(requested, quotes.value))
      // The rates come first, so a new quote is never shown without its conversion.
      await refreshRates({
        ...financialStateStore.state,
        quotes: { ...quotes.value, ...response },
      })
      const current = new Map(
        instruments.value.map((instrument) => [instrument.id, quoteSourceKey(instrument)]),
      )
      const nextQuotes = Object.fromEntries(
        Object.entries(response).filter(
          ([id]) => current.has(id) && current.get(id) === sources.get(id),
        ),
      )
      if (Object.keys(nextQuotes).length) {
        financialStateStore.commitState((draft) => {
          draft.quotes = { ...draft.quotes, ...nextQuotes }
        })
        if (!isReadOnlyDemoActive()) {
          rememberQuotes(
            syncStore.userId,
            Object.fromEntries(
              instruments.value.flatMap((instrument) => {
                const quote = quotes.value[instrument.id]
                return quote ? [[instrument.id, { source: quoteSourceKey(instrument), quote }]] : []
              }),
            ),
          )
        }
      }
      lastRefreshAt.value = new Date().toISOString()
      tickClock()
      return true
    } catch (error) {
      errorMessage.value =
        error instanceof Error ? error.message : 'No se pudieron cargar las cotizaciones'
      // The prices already known still need today's rate.
      await refreshRates()
      return false
    }
  }

  /** Pairs of the last request: one without an answer waits for the next round. */
  let askedPairs: readonly string[] = []
  let ratesRequest: { key: string; done: Promise<void> } | null = null

  /**
   * Loads today's rates for a state's prices. One that does not come back
   * keeps its last value, as late.
   */
  function refreshRates(state: State = financialStateStore.state): Promise<void> {
    const currencies = foreignPriceCurrencies(state)
    if (!currencies.length) return Promise.resolve()
    const base = baseCurrencyOf(state)
    const key = `${currencies.join(',')}/${base}`
    // Several views keep the quotes live at once: they share the request.
    if (ratesRequest?.key === key) return ratesRequest.done
    const request = { key, done: loadRates(currencies, base) }
    ratesRequest = request
    return request.done.finally(() => {
      if (ratesRequest === request) ratesRequest = null
    })
  }

  /** Asks for the missing rates, unless they were already asked for in this round. */
  async function refreshMissingRates(): Promise<void> {
    if (missingRates.value.some((pair) => !askedPairs.includes(pair))) await refreshRates()
  }

  async function loadRates(currencies: readonly string[], base: string): Promise<void> {
    const pairs = currencies.map((currency) => ratePair(currency, base))
    askedPairs = pairs
    const loaded = await runClientHttp(fetchExchangeRates(currencies, base)).catch(
      (): ExchangeRates => ({}),
    )
    const next = { ...fxRates.value }
    for (const pair of pairs) {
      if (loaded[pair]) next[pair] = loaded[pair]
      else if (next[pair]) next[pair] = { ...next[pair], stale: true }
    }
    fxRates.value = next
    if (!isReadOnlyDemoActive()) rememberRates(syncStore.userId, next)
  }

  /**
   * Links this instrument's unlinked movements as one durable intent (#487):
   * accepted once it is stored on this device; its progress and any failure
   * show in the sync status.
   */
  function linkExistingMovements(instrumentId: string): Promise<InstrumentLinkAcceptance> {
    return syncStore.runIntention(
      linkInstrumentMovements({
        instrumentId,
        onError: (message) => {
          errorMessage.value = message
        },
      }),
      { targets: 0, accepted: false },
    )
  }

  /**
   * Queues the tracking link when neither the server cache nor the queue
   * has it yet — a movement must never be queued ahead of the instrument
   * it references.
   */
  async function persistInstrumentIfNeeded(instrument: Instrument): Promise<void> {
    if (isReadOnlyDemoActive() || !syncStore.userId) return
    // Already on the server when the State's instrument carries an
    // acknowledged tracking link (#624).
    const live = instruments.value.find((item) => item.id === instrument.id)
    if (live?.trackingId && typeof live.version === 'number') return
    const queued = await syncStore.findQueuedUserInstrumentCommand(instrument.id, null)
    if (queued) return
    await persistConfiguration(instrument, true)
  }

  return {
    instruments,
    quotes,
    /** The shared clock, moved forward every minute while quotes are live. */
    now,
    valuation,
    investmentToday,
    fxRates,
    missingRates,
    errorMessage,
    addInstrument,
    addInstrumentLocal,
    ensureInstrument,
    /** Queues (and awaits) the tracking-link create of a locally added instrument. */
    queueInstrumentCreate: (instrument: Instrument) => persistConfiguration(instrument, true),
    persistInstrumentIfNeeded,
    /** Settles configuration writes queued so far (used by the instrument link). */
    flushConfigurationWrites: () => configurationWrites,
    removeInstrument,
    setQuoteTicker,
    adoptPriceSource,
    clearQuoteTicker,
    reviewSplit,
    linkExistingMovements,
    refreshQuotes,
    refreshMissingRates,
    startClock,
  }
})
