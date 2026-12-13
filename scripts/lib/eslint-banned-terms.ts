import { relative, sep } from 'node:path'

import type { Rule } from 'eslint'

/**
 * Keeps the retired vocabulary out of the code (#614, #615): the words that
 * named the former JSON model and its second incarnation must not come back
 * as identifiers, literals or comments. Longer version numbers are fine —
 * the patterns need a word boundary and no following digit, so a vendored
 * `@astrojs/cloudflare` v14 comment is not flagged.
 *
 * The only exception, and no other: third-party service URLs whose paths
 * carry a version segment we do not own (Stock Events, Bitvavo, Google
 * sign-in). Only the exact substrings below pass, and only inside the
 * literal that carries them.
 *
 * The banned words are assembled at runtime so this file does not contain
 * them itself and needs no exemption of its own. SQL migrations are not
 * linted by ESLint; the squashed base migration carries none of the words,
 * which the epic audit greps for directly.
 */

const versionWord = (digit: number): string => `v${digit}`

const SYNC_RETIRED = ['sync', '-', versionWord(2)].join('')
const RETIRED_WORD = ['leg', 'acy'].join('')

const BANNED: Array<{ pattern: RegExp; label: string }> = [
  { pattern: new RegExp(SYNC_RETIRED, 'i'), label: SYNC_RETIRED },
  { pattern: new RegExp(RETIRED_WORD, 'i'), label: RETIRED_WORD },
  { pattern: new RegExp(`\\b${versionWord(1)}(?!\\d)`, 'i'), label: versionWord(1) },
  { pattern: new RegExp(`\\b${versionWord(2)}(?!\\d)`, 'i'), label: versionWord(2) },
]

/** Exact substrings of third-party URLs that may carry a version segment. */
const THIRD_PARTY_URLS = ['stockevents.app/api/v1', '/v2/account/history', 'oauth2/v2/auth']

/** The SFC and Astro processors lint each script as `<file>.vue/<n>.ts`. */
function realFile(filename: string): string {
  return filename.replace(/(\.(?:astro|vue))[\\/][^\\/]+$/, '$1')
}

function toRepoPath(absolutePath: string, cwd: string): string {
  return relative(cwd, absolutePath).split(sep).join('/')
}

export const noBannedTerms: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    docs: { description: 'Forbid references to the retired model vocabulary' },
  },
  create(context) {
    const file = toRepoPath(realFile(context.filename), context.cwd)

    function check(text: string, node: Rule.Node, allowThirdPartyUrl: boolean) {
      if (allowThirdPartyUrl && THIRD_PARTY_URLS.some((url) => text.includes(url))) return
      const hit = BANNED.find(({ pattern }) => pattern.test(text))
      if (hit) {
        context.report({
          node,
          message: `«${hit.label}» está retirado (#614): el modelo actual no se llama así. (${file})`,
        })
      }
    }

    return {
      Program(node) {
        for (const comment of context.sourceCode.getAllComments()) {
          check(comment.value, comment as unknown as Rule.Node, false)
        }
        void node
      },
      Identifier(node) {
        check(node.name, node, false)
      },
      Literal(node) {
        if (typeof node.value === 'string') check(node.value, node, true)
      },
      TemplateLiteral(node) {
        for (const quasi of node.quasis) {
          if (quasi.value.cooked) check(quasi.value.cooked, quasi as Rule.Node, true)
        }
      },
    }
  },
}

export const bannedTerms = {
  rules: { 'no-banned-terms': noBannedTerms },
}
