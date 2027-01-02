import { readFileSync } from 'node:fs'
import type { Rule } from 'eslint'

/**
 * Spacing (DESIGN.md, Espaciado): a margin, padding, gap or offset names the
 * relation it expresses with a token, so the same relation never gets two
 * sizes. Bare steps are left for the room an overlaid control takes (40px or
 * more) and `px` for overlapping a hairline. A name that is no token is an
 * error too: Tailwind generates nothing for it and the gap silently is zero.
 */

const STYLES = new URL('../../src/neon/styles/neon.css', import.meta.url)

const TOKENS = new Set(
  [...readFileSync(STYLES, 'utf8').matchAll(/--spacing-([a-z]+):/g)].map(([, name]) => name),
)
const KEYWORDS = new Set(['auto', 'full', 'px', 'reverse'])

const BOX = String.raw`gap(?:-[xy])?|space-[xy]|(?:scroll-)?[pm](?:[xytrblse]|bs|be)?`
const SIDE = String.raw`(?:-(?:x|y|s|e|bs|be))`
const START = String.raw`(?<=^|[\s"'\`:!])-?`
const END = String.raw`(?=!?(?:["'\`\s]|$))`

const VALUE = new RegExp(
  String.raw`${START}(?:${BOX}|(?:top|right|bottom|left|start|end|inset)${SIDE}?)-(\d[\d.]*|\[[^\]\s]+\])${END}`,
  'g',
)
/** Only where the prefix is surely a utility: `top-left` or `inset-inline` are words of CSS. */
const NAME = new RegExp(String.raw`${START}(?:${BOX}|inset${SIDE})-([a-z][a-z-]*)${END}`, 'g')

/** Fractions of a rem step and raw lengths; `em` follows the type and variables carry a token. */
function isLoose(utility: string, value: string): boolean {
  if (value.startsWith('[')) {
    const lengths = [...value.matchAll(/([\d.]+)(px|rem)\b/g)].map(
      ([, size, unit]) => Number(size) * (unit === 'rem' ? 16 : 1),
    )
    // An arrow's half side and the like are geometry, only as an offset.
    if (/^-?(?:top|right|bottom|left|start|end|inset)/.test(utility)) return false
    return lengths.some((size) => size > 1 && size % 4 !== 0) || /\dv[wh]|\dcq|%/.test(value)
  }
  const step = Number(value)
  return step !== 0 && (step < 10 || !Number.isInteger(step))
}

export const noLooseSpacing: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    docs: { description: 'Spacing utilities name a token of DESIGN.md' },
  },
  create(context) {
    const { text } = context.sourceCode
    function report(match: RegExpMatchArray, message: string) {
      const start = match.index!
      context.report({
        loc: {
          start: context.sourceCode.getLocFromIndex(start),
          end: context.sourceCode.getLocFromIndex(start + match[0].length),
        },
        message,
      })
    }
    const tokens = [...TOKENS].join(', ')
    return {
      Program() {
        for (const match of text.matchAll(VALUE)) {
          if (isLoose(match[0], match[1]))
            report(match, `«${match[0]}» no nombra una relación: usa un token (${tokens}).`)
        }
        for (const match of text.matchAll(NAME)) {
          if (!TOKENS.has(match[1]) && !KEYWORDS.has(match[1]))
            report(match, `«${match[0]}» no existe y no deja hueco: los tokens son ${tokens}.`)
        }
      },
    }
  },
}

export const spacing = { rules: { 'no-loose-spacing': noLooseSpacing } }
