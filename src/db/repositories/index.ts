/**
 * Barrel re-exporting every repository module as a namespace, so callers
 * (API routes, maintenance scripts) can do
 * `import { accountsRepository } from "src/db/repositories"` without
 * memorizing per-file paths. Each module is also importable directly.
 */

export * as usersRepository from './users'
export * as userSettingsRepository from './user-settings'
export * as accountsRepository from './accounts'
export * as transactionsRepository from './transactions'
export * as subscriptionsRepository from './subscriptions'
export * as recurringRulesRepository from './recurring-rules'
export * as pendingMovementsRepository from './pending-movements'
export * as budgetEntriesRepository from './budget-entries'
export * as goalsRepository from './goals'
export * as wealthRepository from './wealth'
export * as contributionsRepository from './contributions'
export * as marketRepository from './market'
export * as exchangeRatesRepository from './exchange-rates'
export * as integrationCredentialsRepository from './integration-credentials'
export * as integrationsRepository from './integrations'
export * as stockeventsSymbolMappingsRepository from './stockevents-symbol-mappings'
export * as stockeventsCashMappingsRepository from './stockevents-cash-mappings'
export * as stockeventsDeliveriesRepository from './stockevents-deliveries'
export * as syncRepository from './sync'
export * as auditEventsRepository from './audit-events'
export * as issueReportsRepository from './issue-reports'
