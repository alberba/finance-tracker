import type { Instrument } from '../../scripts/types'
import type { QuoteProvider } from '../../scripts/types'

/** How an instrument type reads in the interface. */
export const INSTRUMENT_TYPE_LABEL: Record<Instrument['type'], string> = {
  stock: 'Acción',
  etf: 'ETF',
  fund: 'Fondo',
  crypto: 'Cripto',
}

/** Quote providers an instrument can use, as the selects list them. */
export const QUOTE_PROVIDERS: ReadonlyArray<{ value: QuoteProvider; label: string }> = [
  { value: 'yahoo', label: 'Yahoo Finance' },
  { value: 'coingecko', label: 'CoinGecko' },
] as const

export function providerLabel(provider: string): string {
  return QUOTE_PROVIDERS.find((item) => item.value === provider)?.label ?? provider
}

/** The instruments in use, as the forms offer them: «AGED · XETRA», in alphabetical order. */
export function instrumentOptions(
  instruments: readonly Pick<Instrument, 'id' | 'symbol' | 'market' | 'active'>[],
): Array<{ value: string; label: string }> {
  return instruments
    .filter((instrument) => instrument.active !== false)
    .map(({ id, symbol, market }) => ({
      value: id,
      label: market ? `${symbol} · ${market}` : symbol,
    }))
    .toSorted(
      (left, right) =>
        left.label.localeCompare(right.label, 'es') || left.value.localeCompare(right.value),
    )
}
