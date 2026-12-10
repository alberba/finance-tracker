import { categoryNameOf } from '../../lib/categories'
import { round2 } from '../../lib/number'
import type { Category, Subscription, SubscriptionFrequency } from '../../scripts/types'

const ANNUAL_OCCURRENCES: Record<SubscriptionFrequency, number> = {
  weekly: 52,
  monthly: 12,
  quarterly: 4,
  yearly: 1,
}

export interface SubscriptionBreakdownRow {
  label: string
  monthlyAmount: number
  annualAmount: number
  share: number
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
  next30DaysAmount: number
  /** Every charge in the next 30 days; `upcomingCharges` lists only the first ones. */
  next30DaysCount: number
  categoryBreakdown: SubscriptionBreakdownRow[]
  upcomingCharges: UpcomingSubscriptionCharge[]
}

export function annualizeSubscription(subscription: Subscription): number {
  return round2(subscription.amount * ANNUAL_OCCURRENCES[subscription.frequency])
}

export function monthlyEquivalent(subscription: Subscription): number {
  return round2(annualizeSubscription(subscription) / 12)
}

export function buildSubscriptionAnalysis(
  subscriptions: Subscription[],
  todayIso: string,
  categories: readonly Category[] = [],
): SubscriptionAnalysis {
  const active = subscriptions.filter((subscription) => subscription.active)
  const paused = subscriptions.filter((subscription) => !subscription.active)
  const annualCommitment = round2(
    active.reduce((sum, subscription) => sum + annualizeSubscription(subscription), 0),
  )
  const upcomingCharges = buildUpcomingCharges(active, todayIso)

  return {
    activeCount: active.length,
    pausedCount: paused.length,
    monthlyCommitment: round2(annualCommitment / 12),
    annualCommitment,
    pausedAnnualAmount: round2(
      paused.reduce((sum, subscription) => sum + annualizeSubscription(subscription), 0),
    ),
    next30DaysAmount: round2(upcomingCharges.reduce((sum, charge) => sum + charge.amount, 0)),
    next30DaysCount: upcomingCharges.length,
    categoryBreakdown: buildBreakdown(active, (subscription) =>
      subscription.categoryId ? categoryNameOf(categories, subscription.categoryId) : '',
    ),
    upcomingCharges: upcomingCharges.slice(0, 5),
  }
}

function buildBreakdown(
  subscriptions: Subscription[],
  labelFor: (subscription: Subscription) => string,
): SubscriptionBreakdownRow[] {
  const annualByLabel = new Map<string, number>()
  subscriptions.forEach((subscription) => {
    const label = labelFor(subscription).trim() || 'Sin clasificar'
    annualByLabel.set(label, (annualByLabel.get(label) || 0) + annualizeSubscription(subscription))
  })
  const total = Array.from(annualByLabel.values()).reduce((sum, amount) => sum + amount, 0)
  return Array.from(annualByLabel, ([label, annualAmount]) => ({
    label,
    annualAmount: round2(annualAmount),
    monthlyAmount: round2(annualAmount / 12),
    share: total > 0 ? annualAmount / total : 0,
  })).sort((a, b) => b.annualAmount - a.annualAmount || a.label.localeCompare(b.label))
}

function buildUpcomingCharges(
  subscriptions: Subscription[],
  todayIso: string,
): UpcomingSubscriptionCharge[] {
  const start = parseIsoDate(todayIso)
  return start ? projectCharges(subscriptions, todayIso, addUtcDays(start, 30)) : []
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
  return end ? projectCharges(subscriptions, todayIso, end) : []
}

function projectCharges(
  subscriptions: Subscription[],
  todayIso: string,
  end: Date,
): UpcomingSubscriptionCharge[] {
  const start = parseIsoDate(todayIso)
  if (!start) return []

  return subscriptions
    .flatMap((subscription) => {
      const firstCharge = parseIsoDate(subscription.nextChargeDate)
      if (!firstCharge) return []
      const charges: UpcomingSubscriptionCharge[] = []
      // Follow the actual next charge (which may be on a different day than
      // the contract start); the anchor is that day, not the previous drift.
      const anchorDay = firstCharge.getUTCDate()
      let chargeDate = firstCharge
      while (chargeDate < start) {
        chargeDate = nextOccurrence(chargeDate, subscription.frequency, anchorDay)
      }
      while (chargeDate <= end) {
        const date = chargeDate.toISOString().slice(0, 10)
        charges.push({
          id: `${subscription.id}:${date}`,
          name: subscription.name,
          date,
          amount: round2(subscription.amount),
          daysUntilCharge: utcDayNumber(chargeDate) - utcDayNumber(start),
        })
        chargeDate = nextOccurrence(chargeDate, subscription.frequency, anchorDay)
      }
      return charges
    })
    .sort((a, b) => a.daysUntilCharge - b.daysUntilCharge || a.name.localeCompare(b.name))
}

function nextOccurrence(date: Date, frequency: SubscriptionFrequency, anchorDay: number): Date {
  if (frequency === 'weekly') {
    const next = new Date(date)
    next.setUTCDate(next.getUTCDate() + 7)
    return next
  }
  const months = frequency === 'monthly' ? 1 : frequency === 'quarterly' ? 3 : 12
  const targetMonth = date.getUTCMonth() + months
  const targetYear = date.getUTCFullYear() + Math.floor(targetMonth / 12)
  const normalizedMonth = ((targetMonth % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate()
  return new Date(Date.UTC(targetYear, normalizedMonth, Math.min(anchorDay, lastDay)))
}

function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) ? parsed : null
}

function addUtcDays(date: Date, days: number): Date {
  const result = new Date(date)
  result.setUTCDate(result.getUTCDate() + days)
  return result
}

function utcDayNumber(date: Date): number {
  return Math.floor(date.getTime() / 86_400_000)
}
