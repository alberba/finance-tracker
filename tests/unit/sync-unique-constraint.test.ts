/**
 * `isUniqueConstraintError` must see through Drizzle's wrapping
 * (FINANCE-TRACKER-6): SQLite raises `UNIQUE constraint failed: ...`
 * but the caller receives `DrizzleQueryError: Failed query: ...` with the
 * SQLite error as `cause`. Matching only the outer message lets a retried
 * command 500 instead of replaying its stored result.
 */

import { describe, expect, it } from 'vitest'
import { isUniqueConstraintError } from '../../src/lib/server/sync/apply-command'

describe('isUniqueConstraintError', () => {
  it('matches a bare SQLite unique violation', () => {
    expect(isUniqueConstraintError(new Error('UNIQUE constraint failed: sync_commands.id'))).toBe(
      true,
    )
  })

  it('matches a Drizzle-wrapped SQLite unique violation via the cause chain', () => {
    const sqliteError = new Error('UNIQUE constraint failed: sync_commands.id')
    const wrapped = new Error(
      'Failed query: insert into "sync_commands" ("id", "user_id", "command_type", "payload", "status", "result", "created_at") values (?, ?, ?, ?, ?, ?, ?)',
      { cause: sqliteError },
    )
    expect(isUniqueConstraintError(wrapped)).toBe(true)
  })

  it('rejects unrelated query failures', () => {
    const cause = new Error('no such table: stockevents_cash_sync_entries')
    const wrapped = new Error('Failed query: select ... from "stockevents_cash_sync_entries"', {
      cause,
    })
    expect(isUniqueConstraintError(wrapped)).toBe(false)
    expect(isUniqueConstraintError(new Error('connection reset'))).toBe(false)
    expect(isUniqueConstraintError(null)).toBe(false)
  })
})
