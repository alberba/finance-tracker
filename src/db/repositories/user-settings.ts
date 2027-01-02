/** `user_settings` repository — one row per user, currency/locale/theme prefs. */

import type { DashboardLayoutPreference } from '../../lib/dashboard-layout'
import {
  SETTINGS_BOOLEAN_FIELDS,
  settingsFlagToStored,
} from '../../lib/server/sync/command-schemas'
import type { InvestmentGrouping } from '../../domain/investment/grouping-preference'

import { and, eq } from 'drizzle-orm'
import { lift } from '../database'
import { userSettings } from '../schema'
import { type Db, nowIso, versionGuard } from './shared'

export type UserSettingsRow = typeof userSettings.$inferSelect

export interface CreateUserSettingsInput {
  currency?: string
  locale?: string | null
  theme?: string | null
  dashboardLayout?: DashboardLayoutPreference | null
  investmentGrouping?: InvestmentGrouping | null
  onboardingPresented?: boolean
  onboardingDismissed?: boolean
  onboardingCompleted?: boolean
  onboardingStep?: number
  tourDesktopSeen?: boolean
  tourMobileSeen?: boolean
  stockeventsEnabled?: boolean
  stockeventsTradesToCash?: boolean
  stockeventsImportedTrades?: boolean
}

export interface UpdateUserSettingsInput {
  currency?: string
  locale?: string | null
  theme?: string | null
  dashboardLayout?: DashboardLayoutPreference | null
  investmentGrouping?: InvestmentGrouping | null
  onboardingPresented?: boolean
  onboardingDismissed?: boolean
  onboardingCompleted?: boolean
  onboardingStep?: number
  tourDesktopSeen?: boolean
  tourMobileSeen?: boolean
  stockeventsEnabled?: boolean
  stockeventsTradesToCash?: boolean
  stockeventsImportedTrades?: boolean
}

/** Turning it on again, from another device too, does not move when it was. */
function importedSince(
  { stockeventsImportedTrades: on }: UpdateUserSettingsInput,
  existing?: UserSettingsRow,
): string | null {
  if (on === undefined) return existing?.stockeventsImportedSince ?? null
  return on ? (existing?.stockeventsImportedSince ?? nowIso()) : null
}

async function getSql(db: Db, userId: string): Promise<UserSettingsRow | undefined> {
  const [row] = await db.select().from(userSettings).where(eq(userSettings.userId, userId))
  return row
}

async function createSql(
  db: Db,
  userId: string,
  input: CreateUserSettingsInput = {},
): Promise<UserSettingsRow> {
  const now = nowIso()
  const [row] = await db
    .insert(userSettings)
    .values({
      userId,
      currency: input.currency ?? 'EUR',
      locale: input.locale ?? null,
      theme: input.theme ?? null,
      dashboardLayout: input.dashboardLayout ?? null,
      investmentGrouping: input.investmentGrouping ?? null,
      onboardingStep: input.onboardingStep ?? 0,
      ...Object.fromEntries(
        SETTINGS_BOOLEAN_FIELDS.map((field) => [field, settingsFlagToStored(input[field]) ?? 0]),
      ),
      stockeventsImportedSince: importedSince(input),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
  return row
}

async function updateSql(
  db: Db,
  userId: string,
  input: UpdateUserSettingsInput,
  expectedVersion?: number,
): Promise<UserSettingsRow | undefined> {
  const existing = await getSql(db, userId)
  if (!existing) {
    return undefined
  }
  const [row] = await db
    .update(userSettings)
    .set({
      currency: input.currency ?? existing.currency,
      locale: input.locale === undefined ? existing.locale : input.locale,
      theme: input.theme === undefined ? existing.theme : input.theme,
      dashboardLayout:
        input.dashboardLayout === undefined ? existing.dashboardLayout : input.dashboardLayout,
      investmentGrouping:
        input.investmentGrouping === undefined
          ? existing.investmentGrouping
          : input.investmentGrouping,
      onboardingStep: input.onboardingStep ?? existing.onboardingStep,
      ...Object.fromEntries(
        SETTINGS_BOOLEAN_FIELDS.map((field) => [
          field,
          settingsFlagToStored(input[field]) ?? existing[field],
        ]),
      ),
      stockeventsImportedSince: importedSince(input, existing),
      updatedAt: nowIso(),
      version: existing.version + 1,
    })
    .where(
      and(
        eq(userSettings.id, existing.id),
        eq(userSettings.userId, userId),
        versionGuard(userSettings.version, expectedVersion),
      ),
    )
    .returning()
  return row
}

export const get = lift(getSql)
export const create = lift(createSql)
export const update = lift(updateSql)

async function restartImportedTradesSql(db: Db, userId: string): Promise<void> {
  await db
    .update(userSettings)
    .set({ stockeventsImportedSince: nowIso() })
    .where(and(eq(userSettings.userId, userId), eq(userSettings.stockeventsImportedTrades, 1)))
}

/** If the imported trades are sent, counts them from now on. */
export const restartImportedTrades = lift(restartImportedTradesSql)
