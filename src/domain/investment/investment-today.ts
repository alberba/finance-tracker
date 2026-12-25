import type { ExchangeRates } from './exchange-rates'
import type { Month } from '../../lib/month'
import type { AccountPosition, UninstrumentedHolding } from './positions'

// La inversión de hoy, a mercado (#503, ADR 0013): el único valor que las
// secciones usan para el mes en curso del año en curso. Se calcula una vez
// (`buildInvestmentToday`) y `todayAccountsAt` decide a qué mes se aplica.

/** What an investment account is worth today and what that is made of. */
export interface AccountToday {
  /** Its positions plus what it holds with no instrument. */
  value: number
  /** Something in it has a quote; otherwise it is worth its close plus its movements. */
  quoted: boolean
  positions: AccountPosition[]
  other: UninstrumentedHolding
}

export interface InvestmentToday {
  /** Today's ISO day. */
  date: string
  year: number
  month: Month
  /** Every investment account, by id. */
  accounts: ReadonlyMap<string, AccountToday>
  /** The rates it was read with, for what is compared with it. */
  fxRates?: ExchangeRates
}

/** Today's accounts when `month` of `year` is the current one; any other month keeps its closes. */
export function todayAccountsAt(
  today: InvestmentToday | undefined,
  year: number,
  month: number,
): InvestmentToday['accounts'] | undefined {
  return today?.year === year && today.month === month ? today.accounts : undefined
}
