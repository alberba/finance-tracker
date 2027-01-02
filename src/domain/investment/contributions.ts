import type { Month } from '../../lib/month'
import { deriveContributionFlow, toSnapshotDate } from '../../scripts/contribution-workflow'
import type { State } from '../../scripts/types'
import { round2 } from '../../scripts/utils'
import {
  ACCOUNT_START,
  accountLedgers,
  bookValue,
  investmentLedgers,
  monthEnd,
  type AccountLedger,
} from './account-ledger'
import { twrLiquidityAccounts } from './calculations'
import type { InvestmentToday } from './investment-today'

// La rentabilidad por tiempo (TWR): la de cada tramo entre dos cierres,
// encadenada. En cada tramo, Dietz modificado: lo que ganó la cartera entre el
// capital que tuvo trabajando, con cada euro pesado por los días que estuvo.
//
//   r = (final − inicial − flujos) / max(inicial, inicial + Σ peso × flujo)
//
// Es una estimación: no se sabe lo que valía la cartera el día de cada compra.
// Límite conocido: un interés o un dividendo cobrado en una cuenta de liquidez
// cuenta como dinero que entra, no como ganancia.

/** A day the whole portfolio has a known value: a close, or today. */
interface ValuePoint {
  /** The month end it stands for (`monthEnd`). */
  at: number
  date: string
}

/** Money in (positive) or out of the portfolio on a day. */
interface Flow {
  date: string
  amount: number
}

const dayNumber = (date: string) => Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / 86_400_000

const total = (flows: readonly Pick<Flow, 'amount'>[]) =>
  flows.reduce((sum, { amount }) => sum + amount, 0)

/** The return of a stretch as a fraction. `flows` are those of the stretch, by date. */
function stretchReturn(start: Flow, end: Flow, flows: readonly Flow[]): number {
  let from = dayNumber(start.date)
  let until = dayNumber(end.date)
  const dated = flows
    .map(({ date, amount }) => ({
      day: Math.min(Math.max(dayNumber(date), from), until),
      amount,
    }))
    .toSorted((a, b) => a.day - b.day || b.amount - a.amount)
  const gain = end.amount - start.amount - total(flows)

  // With nothing at the start the stretch begins with the first purchases, and
  // with nothing at the end it finishes with the last sale.
  let capital = start.amount
  if (capital <= 0 && dated.length) {
    from = dated[0].day
    while (dated.length && dated[0].day === from && dated[0].amount > 0) {
      capital += dated.shift()!.amount
    }
  }
  if (end.amount <= 0 && dated.length) until = dated.at(-1)!.day

  const span = until - from
  const weighted = dated.reduce(
    (sum, { day, amount }) => sum + (span > 0 ? (amount * (until - day)) / span : 0),
    capital,
  )
  // What a sale takes out early never makes the base smaller than what there was.
  const base = Math.max(capital, weighted)
  if (base <= 0) return 0
  // Money that came in at the last moment weighs little, and what it won or lost would be put
  // down to the little there was before.
  const putIn = capital + total(dated.filter(({ amount }) => amount > 0))
  return gain / (gain < -base || base < putIn / 4 ? putIn : base)
}

/**
 * What the saved contributions put into the `accountIds` accounts that no movement explains, as
 * `moved` accounts for. What one shared out to an account that isn't measured never came in.
 */
function savedFlows(
  state: State,
  from: number,
  to: number,
  moved: readonly Flow[],
  accountIds: ReadonlySet<string>,
): Flow[] {
  let into = total(moved.filter(({ amount }) => amount > 0))
  let out = total(moved.filter(({ amount }) => amount < 0))
  return state.contributions
    .map((item) => {
      const { flow, allocations } = deriveContributionFlow(item)
      const own = allocations.filter(({ accountId }) => accountIds.has(accountId))
      return {
        date: String(item.portfolioDate || item.date || '').trim(),
        amount: flow,
        most: allocations.length ? total(own) : Number.POSITIVE_INFINITY,
      }
    })
    .filter(({ date }) => {
      const at = monthEnd(Number(date.slice(0, 4)), 0) + Number(date.slice(5, 7))
      return date !== '' && at > from && at <= to
    })
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .flatMap(({ date, amount, most }) => {
      const covered = amount > 0 ? Math.min(amount, into) : Math.max(amount, out)
      if (amount > 0) into -= covered
      else out -= covered
      const left = Math.min(amount - covered, most)
      return left === 0 ? [] : [{ date, amount: left }]
    })
}

/**
 * How much the portfolio grew, 1 being nothing, from each point it has a value to the next, and
 * the day it had money in from: none while it has nothing.
 */
function growthByPoint(
  state: State,
  today: InvestmentToday | undefined,
): Array<{ at: number; growth: number; since: string | undefined }> {
  const ledgers = accountLedgers(state)
  const accounts = [
    ...investmentLedgers(ledgers),
    ...twrLiquidityAccounts(state).flatMap(({ id }) => {
      const ledger = ledgers.get(id)
      return ledger ? [[id, ledger] as const] : []
    }),
  ]
  const accountIds = new Set(accounts.map(([id]) => id))
  const todayAt = today ? monthEnd(today.year, today.month) : null
  const closes = state.wealthSnapshots.map(({ year, month }) => {
    const at = monthEnd(year, month)
    return { at, date: toSnapshotDate(year, month) }
  })
  // Today closes the month in course, even one already closed.
  const measured =
    today && todayAt !== null ? [...closes, { at: todayAt, date: today.date }] : closes
  const points = [...new Map(measured.map((point) => [point.at, point])).values()].toSorted(
    (a, b) => a.at - b.at,
  )
  const accountValueAt = (id: string, ledger: AccountLedger, at: number) =>
    (at === todayAt ? today?.accounts.get(id)?.value : undefined) ?? bookValue(ledger, at)
  const valueAt = (at: number) =>
    round2(accounts.reduce((sum, [id, ledger]) => sum + accountValueAt(id, ledger, at), 0))

  /**
   * Whether the account shows up in the portfolio at this point, the first that says
   * what it is worth and nothing tells what was put in: it has no movement, or an
   * opening with no price.
   */
  function joinsAt({ openingBalance, closes: own, moves }: AccountLedger, at: number): boolean {
    const known = moves.filter((move) => move.at <= at)
    return (
      openingBalance === 0 &&
      (own[0]?.at === at || (at === todayAt && !own.some((close) => close.at < at))) &&
      (!known.length || known.some(({ tx, amount }) => tx.side === 'opening' && amount === 0))
    )
  }

  function flowsOf(from: number, to: ValuePoint): Flow[] {
    // What a movement takes from one account and puts in another of the portfolio is no flow.
    const byMovement = new Map<string, Flow>()
    let joined = 0
    for (const [id, ledger] of accounts) {
      if (joinsAt(ledger, to.at)) {
        joined += accountValueAt(id, ledger, to.at) - bookValue(ledger, from)
        continue
      }
      for (const { tx, at, amount } of ledger.moves) {
        if (at <= from || at > to.at) continue
        const flow = byMovement.get(tx.id) ?? { date: tx.date, amount: 0 }
        byMovement.set(tx.id, { ...flow, amount: round2(flow.amount + amount) })
      }
    }
    const flows = [...byMovement.values(), { date: to.date, amount: joined }].filter(
      ({ amount }) => amount !== 0,
    )
    return [...flows, ...savedFlows(state, from, to.at, flows, accountIds)]
  }

  // The opening balances are what there was when the first year began.
  const firstAt = Math.min(
    ...points.map(({ at }) => at),
    ...accounts.flatMap(([, { moves }]) => moves.map(({ at }) => at).filter(Number.isFinite)),
  )
  let start = { at: ACCOUNT_START, date: `${Math.ceil(firstAt / 12) - 2}-12-31` }
  return points.map((point) => {
    const opening = { date: start.date, amount: valueAt(start.at) }
    const flows = flowsOf(start.at, point)
    const growth =
      1 + stretchReturn(opening, { date: point.date, amount: valueAt(point.at) }, flows)
    const since =
      opening.amount > 0
        ? opening.date
        : flows
            .filter(({ amount }) => amount > 0)
            .map(({ date }) => date.slice(0, 10))
            .toSorted()[0]
    start = point
    return { at: point.at, growth, since }
  })
}

/**
 * The cumulative TWR in % at the opening of the year and at each month close
 * up to `month`, from the last close before the year. A month without its own
 * close keeps the last one before it, so a close that wasn't recorded doesn't
 * read as a fall to zero. With `today`, the month in course is worth what the
 * market says.
 */
export function twrSeries(
  state: State,
  month: Month,
  today?: InvestmentToday,
  from = monthEnd(state.year, 0),
): number[] {
  const points = growthByPoint(state, today).filter(({ at }) => at > from)
  return Array.from({ length: monthEnd(state.year, month) - from + 1 }, (_, index) => {
    const growth = points.reduce(
      (total, point) => (point.at <= from + index ? total * point.growth : total),
      1,
    )
    return (growth - 1) * 100
  })
}

/**
 * Where in `twrSeries` the portfolio first had money in, counted from `from`, and the day it did:
 * 0 and no day when it already had it there, 8.5 halfway through September in a series that opens
 * the year. Selling everything later does not move it.
 */
export function twrStart(
  state: State,
  today?: InvestmentToday,
  from = monthEnd(state.year, 0),
): { at: number; date: string | null } {
  const since = growthByPoint(state, today).find(
    (point) => point.at > from && point.at <= monthEnd(state.year, 12) && point.since,
  )?.since
  if (!since) return { at: 0, date: null }
  const year = Number(since.slice(0, 4))
  const month = Number(since.slice(5, 7)) as Month
  // The month in course ends today: that is the day of its last point.
  const days = today?.date.startsWith(since.slice(0, 7))
    ? Number(today.date.slice(8, 10))
    : new Date(Date.UTC(year, month, 0)).getUTCDate()
  const at = monthEnd(year, month) - from - 1 + Math.min(1, Number(since.slice(8, 10)) / days)
  return at > 0 ? { at, date: since.slice(0, 10) } : { at: 0, date: null }
}
