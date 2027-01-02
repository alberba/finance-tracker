import type { State, Subscription, SubscriptionFrequency } from '../model'
import { roundMoney } from '../../lib/money'
import { monthFromISO, parseISODate } from '../../lib/dates'
import { uid } from '../../lib/ids'

export interface DueSubscriptionsResult {
  generatedCount: number
  advancedCount: number
  /** Ids of the transactions this call created, in creation order (#611). */
  generatedIds: string[]
  /** Ids of the subscriptions whose next charge date advanced (#612). */
  advancedIds: string[]
}

function formatIsoDate(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(
    date.getUTCDate(),
  ).padStart(2, '0')}`
}

function daysInMonth(year: number, zeroBasedMonth: number): number {
  return new Date(Date.UTC(year, zeroBasedMonth + 1, 0)).getUTCDate()
}

function addMonths(date: Date, months: number, anchorDay: number): Date {
  const targetMonth = date.getUTCMonth() + months
  const targetYear = date.getUTCFullYear() + Math.floor(targetMonth / 12)
  const normalizedMonth = ((targetMonth % 12) + 12) % 12
  return new Date(
    Date.UTC(
      targetYear,
      normalizedMonth,
      Math.min(anchorDay, daysInMonth(targetYear, normalizedMonth)),
    ),
  )
}

type Schedule = Pick<Subscription, 'startDate' | 'nextChargeDate' | 'frequency'>

export function advanceSubscriptionDate(subscription: Schedule): string {
  const current = parseISODate(subscription.nextChargeDate)
  const start = parseISODate(subscription.startDate)
  if (!current || !start) {
    return subscription.nextChargeDate
  }

  if (subscription.frequency === 'weekly') {
    current.setUTCDate(current.getUTCDate() + 7)
    return formatIsoDate(current)
  }

  const monthsByFrequency: Record<Exclude<SubscriptionFrequency, 'weekly'>, number> = {
    monthly: 1,
    quarterly: 3,
    yearly: 12,
  }
  return formatIsoDate(
    addMonths(current, monthsByFrequency[subscription.frequency], start.getUTCDate()),
  )
}

export function getFirstUpcomingChargeDate(
  subscription: Pick<Subscription, 'frequency' | 'startDate' | 'nextChargeDate'>,
  today: string,
): string {
  const normalized: Subscription = {
    ...subscription,
    id: '',
    name: '',
    amount: 0,
    accountId: '',
    categoryId: null,
    active: true,
  }
  let candidate = normalized.nextChargeDate
  while (candidate < today) {
    const next = advanceSubscriptionDate({ ...normalized, nextChargeDate: candidate })
    if (next <= candidate) {
      return today
    }
    candidate = next
  }
  return candidate
}

/** An advance of the next charge that did not reach the server: another device had changed the row. */
export interface DroppedAdvance {
  subscriptionId: string
  from: Schedule
  until: string
}

/** Whether that advance already made the charge of this date, so making it again would undo its deletion. */
function charged({ from, until }: DroppedAdvance, date: string): boolean {
  let candidate = from.nextChargeDate
  while (candidate < until && candidate < date) {
    const next = advanceSubscriptionDate({ ...from, nextChargeDate: candidate })
    if (next <= candidate) return false
    candidate = next
  }
  return candidate === date && date < until
}

export function materializeDueSubscriptions(
  state: State,
  today: string,
  dropped: readonly DroppedAdvance[] = [],
): DueSubscriptionsResult {
  let generatedCount = 0
  let advancedCount = 0
  const generatedIds: string[] = []
  const advancedIds: string[] = []

  state.subscriptions.forEach((subscription) => {
    const accountExists = state.accounts.some(
      (account) => account.kind === 'cash' && account.id === subscription.accountId,
    )
    if (!subscription.active || !accountExists) {
      return
    }

    while (subscription.nextChargeDate <= today) {
      const chargeDate = subscription.nextChargeDate
      const alreadyMade =
        state.transactions.some(
          (transaction) =>
            transaction.subscriptionId === subscription.id &&
            transaction.subscriptionChargeDate === chargeDate,
        ) ||
        dropped.some(
          (advance) => advance.subscriptionId === subscription.id && charged(advance, chargeDate),
        )
      if (!alreadyMade) {
        const generatedId = uid('tx')
        generatedIds.push(generatedId)
        state.transactions.push({
          id: generatedId,
          date: chargeDate,
          month: monthFromISO(chargeDate) ?? 1,
          type: 'expense',
          accountId: subscription.accountId,
          categoryId: subscription.categoryId,
          description: subscription.name,
          amount: roundMoney(subscription.amount, state.currency || 'EUR'),
          subscriptionId: subscription.id,
          subscriptionChargeDate: chargeDate,
        })
        generatedCount += 1
      }

      const nextChargeDate = advanceSubscriptionDate(subscription)
      if (nextChargeDate <= subscription.nextChargeDate) {
        break
      }
      subscription.nextChargeDate = nextChargeDate
      advancedCount += 1
      if (!advancedIds.includes(subscription.id)) advancedIds.push(subscription.id)
    }
  })

  return { generatedCount, advancedCount, advancedIds, generatedIds }
}
