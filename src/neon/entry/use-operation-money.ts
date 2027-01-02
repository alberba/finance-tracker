import { computed, onScopeDispose, ref, watch } from 'vue'

import { baseCurrencyOf } from '../../domain/investment/exchange-rates'
import type { ExchangeInput } from '../../domain/investment/operation-exchange'
import { runClientHttp } from '../../lib/client/runtime'
import { formatDecimal, formatMoney, formatUnitPrice } from '../../lib/format'
import { toUnitPriceDecimal } from '../../lib/money'
import { parseDecimal, parseMoneyInput, parseUnitPrice } from '../../lib/number'
import type { OperationExchange } from '../../domain/transactions/operation'
import { computeInvestmentMovement } from '../../domain/investment/investment-movement'
import type { InvestmentSide } from '../../domain/model'
import { fetchOperationRate } from '../../services/market-api'
import { useFinancialStateStore } from '../../stores/financial-state'

/** The part of an operation form its total depends on, with the numbers as typed. */
export interface OperationMoneyForm {
  side: InvestmentSide
  units: string
  unitPrice: string
  fee: string
  /** The currency of the price and the fee; empty while the form is not in use. */
  currency: string
  date: string
  time: string
}

export type RateStatus = 'idle' | 'loading' | 'missing'

/** Typing a time goes through several values: only the last one is asked for. */
const PROPOSE_DELAY_MS = 300

/** A decimal as its field shows it, with every digit it has. */
export function decimalField(value: number | undefined): string {
  return toUnitPriceDecimal(Number(value) || 0).replace('.', ',')
}

/** Six significant digits, like a broker statement: what is shown is what is saved. */
const proposedRate = (rate: number): string => decimalField(Number(rate.toPrecision(6)))

/**
 * The money of an operation form (#694): its total in the base currency and,
 * when it is made in another one, the exchange it is saved with. The rate of its
 * date and time is proposed on choosing a currency and whenever one of the three
 * changes; what the user has typed meanwhile stays.
 */
export function useOperationMoney(form: OperationMoneyForm) {
  const financialStateStore = useFinancialStateStore()
  const rate = ref('')
  const shownIn = ref<OperationExchange['shownIn']>('base')
  const status = ref<RateStatus>('idle')
  /** The rate the app put in the field for the current moment, if any. */
  let proposal = ''

  const base = computed(() => baseCurrencyOf(financialStateStore.state))
  const foreign = computed(() => form.currency !== '' && form.currency !== base.value)
  const moment = computed(() =>
    foreign.value ? [form.currency, base.value, form.date, form.time].join('|') : '',
  )

  let settledMoment = ''
  let timer: ReturnType<typeof setTimeout> | undefined

  async function propose(asked: string): Promise<void> {
    const found = form.date
      ? await runClientHttp(
          fetchOperationRate(form.currency, base.value, { date: form.date, time: form.time }),
        ).catch(() => null)
      : null
    if (asked !== settledMoment) return
    if (found && rate.value.trim() === '') rate.value = proposal = proposedRate(found.rate)
    status.value = found ? 'idle' : 'missing'
  }

  function restart(current: string): void {
    settledMoment = current
    clearTimeout(timer)
    rate.value = proposal = ''
    status.value = current ? 'loading' : 'idle'
    if (current) timer = setTimeout(() => void propose(current), PROPOSE_DELAY_MS)
  }

  watch(
    moment,
    (current) => {
      if (current !== settledMoment) restart(current)
    },
    { immediate: true },
  )
  onScopeDispose(() => {
    clearTimeout(timer)
    settledMoment = ''
  })

  /** Starts from a saved operation, once the form holds it: its rate is not looked up again. */
  function load(exchange: OperationExchange | undefined): void {
    shownIn.value = exchange?.shownIn ?? 'base'
    restart(moment.value)
    if (!exchange) return
    clearTimeout(timer)
    rate.value = decimalField(exchange.rate)
    status.value = 'idle'
  }

  /** Whether the rate is the app's proposal, or still empty, and not something typed. */
  const isRateProposed = (): boolean => rate.value === proposal

  const typedRate = computed(() => parseDecimal(rate.value))
  const amounts = computed(() => {
    const opening = form.side === 'opening'
    const operation = {
      symbol: '',
      currency: form.currency,
      units: parseDecimal(form.units) || 0,
      unitPrice: parseUnitPrice(form.unitPrice) || 0,
      // An opening pays none: the store does not keep it either.
      fee: opening ? 0 : parseMoneyInput(form.fee) || 0,
    }
    const exchangeRate = foreign.value ? typedRate.value : 1
    const compute = (side: InvestmentSide, by: number, amountCurrency = form.currency) =>
      computeInvestmentMovement({
        ...operation,
        side,
        exchangeRate: by,
        amountCurrency,
      })
    const totalOf = (side: InvestmentSide, by: number, amountCurrency?: string) =>
      Math.abs(compute(side, by, amountCurrency).signedAmount)
    return {
      ...operation,
      fee: compute(form.side, 1).normalizedFee,
      // An opening moves no money: what it cost is only shown.
      own: totalOf(opening ? 'buy' : form.side, 1),
      converted: exchangeRate > 0 ? totalOf(form.side, exchangeRate, base.value) : null,
      cost: exchangeRate > 0 ? totalOf('buy', exchangeRate, base.value) : null,
    }
  })

  /** What the operation adds up to in the base currency; «—» until there is a rate. */
  const total = computed(() =>
    amounts.value.converted === null ? '—' : formatMoney(amounts.value.converted, base.value),
  )

  /** «10 × 200,00 US$ + 1,00 US$ = 2.001,00 US$», only in another currency. */
  const breakdown = computed(() => {
    if (!foreign.value) return null
    const { units, unitPrice, fee, own, cost } = amounts.value
    const currency = form.currency
    const opening = form.side === 'opening'
    const feeText =
      fee > 0 ? ` ${form.side === 'sell' ? '−' : '+'} ${formatMoney(fee, currency)}` : ''
    const costText = opening && cost !== null ? ` · ${formatMoney(cost, base.value)}` : ''
    return `${formatDecimal(units)} × ${formatUnitPrice(unitPrice, currency)}${feeText} = ${formatMoney(own, currency)}${costText}`
  })

  /** The exchange as the stores read it. */
  const exchangeInput = (): Required<ExchangeInput> => ({
    currency: form.currency,
    exchangeRate: rate.value,
    shownIn: shownIn.value,
  })

  return {
    base,
    foreign,
    rate,
    shownIn,
    status,
    total,
    breakdown,
    load,
    isRateProposed,
    exchangeInput,
  }
}
