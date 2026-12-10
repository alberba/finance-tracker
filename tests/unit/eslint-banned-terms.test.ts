import { join } from 'node:path'

import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import { bannedTerms } from '../../scripts/lib/eslint-banned-terms'

const cwd = process.cwd()

/** Lints `code` as if it lived at `file` (repo-relative) and returns the rule's messages. */
function bannedMessages(file: string, code: string): string[] {
  const linter = new Linter({ cwd, configType: 'flat' })
  return linter
    .verify(
      code,
      [
        {
          files: ['**/*.ts', '**/*.vue', '**/*.astro'],
          languageOptions: { parser: tseslint.parser },
          plugins: { 'banned-terms': bannedTerms },
          rules: { 'banned-terms/no-banned-terms': 'error' },
        },
      ],
      { filename: join(cwd, file) },
    )
    .map((message) => message.message)
}

describe('banned history terms lint (#614)', () => {
  it('rejects the banned words in identifiers, strings and comments', () => {
    expect(bannedMessages('src/lib/x.ts', 'const legacyId = 1')).toHaveLength(1)
    expect(bannedMessages('src/lib/x.ts', "const key = 'finance-tracker-outbox-v2:x'")).toHaveLength(
      1,
    )
    expect(bannedMessages('src/lib/x.ts', '// vendor v1 shape\nconst a = 1')).toHaveLength(1)
    expect(bannedMessages('src/lib/x.ts', "const path = '/sync-v2/entities'")).toHaveLength(1)
    expect(bannedMessages('src/lib/x.ts', 'const t = `db-${name}-v2`')).toHaveLength(1)
  })

  it('lets third-party service URLs through', () => {
    expect(
      bannedMessages(
        'src/lib/x.ts',
        "const url = 'https://stockevents.app/api/v1'",
      ),
    ).toEqual([])
    expect(bannedMessages('src/lib/x.ts', "const path = '/v2/account/history'")).toEqual([])
    expect(
      bannedMessages('tests/e2e/auth.spec.ts', "const u = 'https://accounts.google.com/o/oauth2/v2/auth**'"),
    ).toEqual([])
  })

  it('does not flag longer version numbers', () => {
    expect(bannedMessages('src/lib/x.ts', '// targets v14 and v10\nconst a = 1')).toEqual([])
  })

  it('exempts the tests that deliberately send the old field shape', () => {
    const code = "const data = { legacyId: 'local' }"
    expect(bannedMessages('tests/integration/d1/api/sync.test.ts', code)).toEqual([])
    expect(bannedMessages('tests/integration/d1/api/data-export-import.test.ts', code)).toEqual([])
    expect(
      bannedMessages('tests/integration/d1/migrations/drop-correlation-id.test.ts', code),
    ).toEqual([])
  })
})
