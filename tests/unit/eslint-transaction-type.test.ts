import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Linter } from 'eslint'
import ts from 'typescript'
import tseslint from 'typescript-eslint'
import vueParser from 'vue-eslint-parser'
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

/** Lints a Vue SFC without a program, as the repo lint does. */
function vueHits(sfc: string): number {
  return isolated(
    (dir) =>
      new Linter({ cwd: dir, configType: 'flat' })
        .verify(
          sfc,
          [
            {
              files: ['**/*.vue'],
              languageOptions: { parser: vueParser, parserOptions: { parser: tseslint.parser } },
              plugins: { 'movement-type': movementType },
              rules: { [RULE]: 'error' },
            },
          ],
          { filename: join(dir, 'Subject.vue') },
        )
        .filter((message) => message.ruleId === RULE).length,
  )
}

const sfc = (script: string, template = 'true'): string =>
  `<script setup lang="ts">\n${script}\n</script>\n<template><p v-if="${template}">x</p></template>`

describe('movement type literal comparisons in TypeScript', () => {
  it('rejects comparing a movement `.type` with a literal', () => {
    expect(typedHits(`export const f = (tx: Transaction) => tx.type === 'saving'`)).toBe(1)
  })

  it('rejects a narrowed movement type compared with a literal', () => {
    expect(typedHits(`export const f = (t: TransactionType) => t !== 'saving'`)).toBe(1)
  })

  it('rejects a plain string holding a movement type compared with a movement-only literal', () => {
    expect(typedHits(`export const f = (s: string) => s === 'saving'`)).toBe(1)
  })

  it('rejects a wire string `.type` compared with the shared literal', () => {
    expect(typedHits(`export const f = (row: WireRow) => row.type === 'investment'`)).toBe(1)
  })

  it('rejects a `String(…)`-wrapped wire `.type` compared with the shared literal', () => {
    expect(
      typedHits(`export const f = (row: WireRow) => String(row.type ?? '') === 'investment'`),
    ).toBe(1)
  })

  it('lets an account kind compare with the shared literal', () => {
    expect(typedHits(`export const f = (account: Account) => account.kind === 'investment'`)).toBe(
      0,
    )
  })

  it('lets an unrelated string compare with the shared literal', () => {
    expect(typedHits(`export const f = (section: string) => section === 'investment'`)).toBe(0)
  })
})

describe('movement type literal comparisons in Vue', () => {
  it('rejects a movement-only literal in a Vue script', () => {
    expect(vueHits(sfc(`const a = (t: { value: string }) => t.value === 'income'`))).toBe(1)
  })

  it('rejects a `.type` compared with the shared literal in a Vue template', () => {
    expect(vueHits(sfc('', `item.type === 'investment'`))).toBe(1)
  })

  it('rejects a `*Type` variable compared with the shared literal in a Vue template', () => {
    expect(vueHits(sfc('', `selectedType === 'investment'`))).toBe(1)
  })

  it('lets a kind compared with the shared literal in a Vue script pass', () => {
    expect(vueHits(sfc(`const a = (p: { kind: string }) => p.kind === 'investment'`))).toBe(0)
  })
})
