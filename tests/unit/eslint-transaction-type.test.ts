import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Linter } from 'eslint'
import ts from 'typescript'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import { movementType } from '../../scripts/lib/eslint-transaction-type'
import { ACCOUNT_KINDS, TRANSACTION_TYPES } from '../../src/scripts/types'

const RULE = 'movement-type/no-type-literal-comparison'

const union = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(' | ')

const TYPES = `
export type TransactionType = ${union(TRANSACTION_TYPES)}
export type AccountKind = ${union(ACCOUNT_KINDS)}
export interface Transaction { type: TransactionType }
export interface Account { kind: AccountKind }
export interface WireRow { type: string }
`

/** Runs `run` in a fresh temp dir, removed when the case ends. */
function isolated<T>(run: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'movement-type-rule-'))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Lints `body` as a TypeScript file with its program, as the repo lint does under src/. */
function typedHits(body: string): number {
  return isolated((dir) => {
    const file = join(dir, 'subject.ts')
    const code = `import type { Account, Transaction, TransactionType, WireRow } from './types'\n${body}`
    writeFileSync(join(dir, 'types.ts'), TYPES)
    writeFileSync(file, code)
    const program = ts.createProgram([file], { strict: true, noEmit: true })
    return new Linter({ cwd: dir, configType: 'flat' })
      .verify(
        code,
        [
          {
            files: ['**/*.ts'],
            languageOptions: { parser: tseslint.parser, parserOptions: { programs: [program] } },
            plugins: { 'movement-type': movementType },
            rules: { [RULE]: 'error' },
          },
        ],
        { filename: file },
      )
      .filter((message) => message.ruleId === RULE).length
  })
}

describe('movement type literal comparisons in TypeScript', () => {
  it('rejects a `String(…)`-wrapped wire `.type` compared with the shared literal', () => {
    expect(
      typedHits(`export const f = (row: WireRow) => String(row.type ?? '') === 'investment'`),
    ).toBe(1)
  })
})
