/**
 * Barrel re-exporting every table, for `drizzle.config.ts` and
 * `src/db/client.ts`. Table modules are split per domain area instead of
 * one giant file.
 */

export * from './users'
export * from './accounts'
export * from './transactions'
export * from './recurring'
export * from './budget'
export * from './wealth'
export * from './market'
export * from './integrations'
export * from './bitvavo'
export * from './sync'

export * from './reports'

export * from './authentication'
