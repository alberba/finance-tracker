import type { SectionId } from '../../config/app-sections'

/** Each section's chunk. The page asks for the one it opens before the workspace is up. */
export const sectionLoaders = {
  dashboard: () => import('../dashboard/NeonDashboardSection.vue'),
  transactions: () => import('../sections/transactions/NeonTransactionsSection.vue'),
  budget: () => import('../sections/budget/NeonBudgetSection.vue'),
  wealth: () => import('../sections/wealth/NeonWealthSection.vue'),
  investment: () => import('../sections/investment/NeonInvestmentSection.vue'),
  goals: () => import('../sections/goals/NeonGoalsSection.vue'),
  settings: () => import('../sections/settings/NeonSettingsSection.vue'),
  data: () => import('../sections/data/NeonDataSection.vue'),
} satisfies Record<SectionId, () => Promise<unknown>>

/** «Mis reportes» is a page, not a section. */
export const reportsLoader = () => import('../sections/reports/NeonReportsSection.vue')
