import { dirname, relative, resolve, sep } from 'node:path'

import type { Rule } from 'eslint'

/**
 * Keeps the financial model (`src/domain`) in one place and pure: it imports itself and the
 * primitives at the root of `src/lib` (numbers, money, months, dates, text), never the stores, the
 * shell, the network or the server. Only the row types `model.ts` derives from come from the sync
 * schemas, as types.
 */
const ROW_SCHEMAS = 'src/lib/server/sync/command-schemas'

const MESSAGE =
  'El modelo financiero (src/domain) solo importa de src/domain y de las piezas sueltas de src/lib.'

const noDomainToAppImports: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    docs: { description: 'Forbid the financial model importing from the rest of the app' },
  },
  create(context) {
    const toRepoPath = (path: string) => relative(context.cwd, path).split(sep).join('/')
    if (!toRepoPath(context.filename).startsWith('src/domain/')) return {}

    function check(
      source: { value?: unknown } | null | undefined,
      node: Rule.Node,
      kind?: unknown,
    ) {
      const specifier = source?.value
      if (typeof specifier !== 'string' || !specifier.startsWith('.')) return
      const target = toRepoPath(resolve(dirname(context.filename), specifier))
      if (target.startsWith('src/domain/') || /^src\/lib\/[^/]+$/.test(target)) return
      if (target === ROW_SCHEMAS && kind === 'type') return
      context.report({ node, message: `${MESSAGE} (${specifier})` })
    }

    return {
      ImportDeclaration: (node) =>
        check(node.source, node, (node as { importKind?: unknown }).importKind),
      ExportAllDeclaration: (node) => check(node.source, node),
      ExportNamedDeclaration: (node) => check(node.source, node),
      ImportExpression: (node) => check(node.source as { value?: unknown }, node),
    }
  },
}

export const domainBoundary = {
  rules: { 'no-domain-to-app-imports': noDomainToAppImports },
}
