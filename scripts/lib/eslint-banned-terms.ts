import { relative, sep } from 'node:path'

import type { Rule } from 'eslint'

/**
 * Keeps the retired vocabulary out of the code (#614): the words that named
 * the former JSON model and its second incarnation must not come back as
 * identifiers, literals or comments. Longer version numbers are fine — the
 * patterns need a word boundary and no following digit, so a vendored
 * `@astrojs/cloudflare v14` comment is not flagged.
 *
 * Two kinds of deliberate exception, and no others:
 *
 * - Third-party service URLs whose paths carry a version segment we do not
 *   own (Stock Events, Bitvavo, Google sign-in). Only the exact substrings
 *   below pass, and only inside the literal that carries them.
 * - Files whose subject is the retired shape itself: this rule and its test,
 *   the migration tests that seed rows before a column was dropped, and
 *   the two tests that send the old field to the server to prove it is
 *   rejected (sync) or ignored (Datos import).
 *
 * SQL migrations are not linted by ESLint at all, so the old migration files
 * stay outside the rule until they are unified (#615).
 */

const BANNED: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /sync-v2/i, label: 'sync-v2' },
  { pattern: /legacy/i, label: 'legacy' },
  { pattern: /\bv1(?!\d)/i, label: 'v1' },
  { pattern: /\bv2(?!\d)/i, label: 'v2' },
]

/** Exact substrings of third-party URLs that may carry a version segment. */
const THIRD_PARTY_URLS = ['stockevents.app/api/v1', '/v2/account/history', 'oauth2/v2/auth']

/** Repo-relative files whose subject is the retired shape itself. */
const EXEMPT_FILES = new Set([
  'scripts/lib/eslint-banned-terms.ts',
  'tests/unit/eslint-banned-terms.test.ts',
  'tests/integration/d1/api/sync.test.ts',
  'tests/integration/d1/api/data-export-import.test.ts',
  'tests/integration/d1/migrations/drop-correlation-id.test.ts',
  'tests/integration/d1/migrations/drop-owner-and-billing-columns.test.ts',
  'tests/integration/auth/migration.test.ts',
])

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
    docs: { description: 'Forbid references to the retired v1/v2 model vocabulary' },
  },
  create(context) {
    const file = toRepoPath(realFile(context.filename), context.cwd)
    if (EXEMPT_FILES.has(file)) return {}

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
