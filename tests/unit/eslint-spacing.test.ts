import { Linter } from 'eslint'
import { describe, expect, it } from 'vitest'

import { spacing } from '../../scripts/lib/eslint-spacing'

/** The utilities the rule rejects in a class list. */
function rejected(classes: string): string[] {
  return new Linter({ configType: 'flat' })
    .verify(`const classes = '${classes}'`, [
      { plugins: { spacing }, rules: { 'spacing/no-loose-spacing': 'error' } },
    ])
    .map(({ message }) => /«(.+?)»/.exec(message)![1])
}

describe('no-loose-spacing', () => {
  it('rechaza medidas sueltas', () => {
    expect(rejected('p-3 hover:gap-2.5 py-[10px] -mx-4')).toEqual([
      'p-3',
      'gap-2.5',
      'py-[10px]',
      '-mx-4',
    ])
  })

  it('rechaza un nombre que no es un token, que Tailwind ignora sin avisar', () => {
    expect(rejected('gap-section frame:px-hueco inset-e-lado')).toEqual([
      'gap-section',
      'px-hueco',
      'inset-e-lado',
    ])
  })

  it('admite los tokens, el sitio de un control y las palabras de CSS', () => {
    expect(rejected('gap-card -mx-gutter ms-auto mt-px pe-12 top-left inset-x-0 p-0')).toEqual([])
  })
})
