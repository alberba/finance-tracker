import { join } from 'node:path'

import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import { bannedTerms } from '../../scripts/lib/eslint-banned-terms'

const cwd = process.cwd()

/**
 * The banned words, assembled at runtime like in the rule itself, so this
 * test file carries none of them literally and needs no exemption either.
 */
const versionWord = (digit: number): string => `v${digit}`
const retiredWord = ['leg', 'acy'].join('')
const syncRetired = ['sync', '-', versionWord(2)].join('')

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
    expect(bannedMessages('src/lib/x.ts', `const ${retiredWord}Id = 1`)).toHaveLength(1)
    expect(
      bannedMessages('src/lib/x.ts', `const key = 'finance-tracker-outbox-${versionWord(2)}:x'`),
    ).toHaveLength(1)
    expect(
      bannedMessages('src/lib/x.ts', `// vendor ${versionWord(1)} shape\nconst a = 1`),
    ).toHaveLength(1)
    expect(bannedMessages('src/lib/x.ts', `const path = '/${syncRetired}/entities'`)).toHaveLength(
      1,
    )
    expect(
      bannedMessages('src/lib/x.ts', 'const t = `db-${name}-${' + versionWord(2) + '}`'),
    ).toHaveLength(1)
  })

  it('lets third-party service URLs through', () => {
    expect(bannedMessages('src/lib/x.ts', "const url = 'https://stockevents.app/api/v1'")).toEqual(
      [],
    )
    expect(bannedMessages('src/lib/x.ts', "const path = '/v2/account/history'")).toEqual([])
    expect(
      bannedMessages(
        'tests/e2e/auth.spec.ts',
        "const u = 'https://accounts.google.com/o/oauth2/v2/auth**'",
      ),
    ).toEqual([])
  })

  it('does not flag longer version numbers', () => {
    expect(
      bannedMessages(
        'src/lib/x.ts',
        `// targets ${versionWord(14)} and ${versionWord(10)}\nconst a = 1`,
      ),
    ).toEqual([])
  })

  it('exempts no repo file (#615): former migration and old-field paths are flagged too', () => {
    const code = `const data = { ${retiredWord}Id: 'local' }`
    for (const file of [
      'tests/integration/server/api/sync.test.ts',
      'tests/integration/server/api/data-export-import.test.ts',
      'tests/integration/server/migrations/drop-correlation-id.test.ts',
      'tests/unit/eslint-banned-terms.test.ts',
      'scripts/lib/eslint-banned-terms.ts',
    ]) {
      expect(bannedMessages(file, code), file).toHaveLength(1)
    }
  })
})
