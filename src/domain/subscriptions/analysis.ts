import { round2 } from '../../lib/number'
import { advanceSubscriptionDate } from '../../scripts/subscriptions'
import type { Subscription, SubscriptionFrequency } from '../../scripts/types'

const ANNUAL_OCCURRENCES: Record<SubscriptionFrequency, number> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  yearly: 1,
}

export interface UpcomingSubscriptionCharge {
  id: string
  name: string
  date: string
  amount: number
  daysUntilCharge: number
}

export interface SubscriptionAnalysis {
  activeCount: number
  pausedCount: number
  monthlyCommitment: number
  annualCommitment: number
  pausedAnnualAmount: number
}

export function annualizeSubscription(subscription: Subscription): number {
  return round2(subscription.amount * ANNUAL_OCCURRENCES[subscription.frequency])
}

export function monthlyEquivalent(subscription: Subscription): number {
  return round2(annualizeSubscription(subscription) / 12)
}

export function buildSubscriptionAnalysis(subscriptions: Subscription[]): SubscriptionAnalysis {
  const active = subscriptions.filter((subscription) => subscription.active)
  const paused = subscriptions.filter((subscription) => !subscription.active)
  const annualCommitment = round2(
    active.reduce((sum, subscription) => sum + annualizeSubscription(subscription), 0),
  )

  return {
    activeCount: active.length,
    pausedCount: paused.length,
    monthlyCommitment: round2(annualCommitment / 12),
    annualCommitment,
    pausedAnnualAmount: round2(
      paused.reduce((sum, subscription) => sum + annualizeSubscription(subscription), 0),
    ),
  }
}

/**
 * Every charge of the given subscriptions from today up to `endIso`, both
 * included, soonest first. It does not look at `active`: the caller filters.
 */
export function projectSubscriptionCharges(
  subscriptions: Subscription[],
  todayIso: string,
  endIso: string,
): UpcomingSubscriptionCharge[] {
  const end = parseIsoDate(endIso)
  const start = parseIsoDate(todayIso)
  if (!start || !end) return []

  return subscriptions
    .flatMap((subscription) => {
      const charges: UpcomingSubscriptionCharge[] = []
      let chargeDate = parseIsoDate(subscription.nextChargeDate)
      while (chargeDate && chargeDate <= end) {
        const date = chargeDate.toISOString().slice(0, 10)
        if (chargeDate >= start) {
          charges.push({
            id: `${subscription.id}:${date}`,
            name: subscription.name,
            date,
            amount: round2(subscription.amount),
            daysUntilCharge: utcDayNumber(chargeDate) - utcDayNumber(start),
          })
        }
        // The same step the charge itself takes, so the forecast cannot drift from it.
        chargeDate = parseIsoDate(
          advanceSubscriptionDate({ ...subscription, nextChargeDate: date }),
        )
      }
      return charges
    })
    .sort((a, b) => a.daysUntilCharge - b.daysUntilCharge || a.name.localeCompare(b.name))
}

function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) ? parsed : null
}

function utcDayNumber(date: Date): number {
  return Math.floor(date.getTime() / 86_400_000)
}
