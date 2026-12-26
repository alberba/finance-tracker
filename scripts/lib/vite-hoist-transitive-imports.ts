import { dirname, posix, relative } from 'node:path'

import type { Plugin } from 'vite'

/**
 * Rollup's `output.hoistTransitiveImports`, which Rolldown does not implement.
 *
 * Astro loads every island with a bare `import(componentUrl)` and every
 * `<script>` as a module entry, without Vite's preload list. The browser then
 * discovers the chunk graph one level at a time: an island's chunk names its
 * direct imports, each of those names the next level, and so on (five round
 * trips on the dashboard). Naming every transitive static import in the entry
 * chunk itself lets the browser request the whole graph after the first
 * response.
 *
 * The imports are appended after the chunk's own: a module reached through an
 * earlier import has already been evaluated by then, so evaluation order does
 * not change. No module is added to the page; they were all loaded anyway.
 *
 * It runs after Vite's own clean-up (`enforce: 'post'`), which deletes the chunks
 * that only held styles: importing one of those is a 404 and the page never starts.
 */
export function hoistTransitiveImports(): Plugin {
  return {
    name: 'finance:hoist-transitive-imports',
    apply: 'build',
    enforce: 'post',
    applyToEnvironment: (environment) => environment.name === 'client',
    generateBundle(_options, bundle) {
      const chunks = new Map(
        Object.values(bundle).flatMap((output) =>
          output.type === 'chunk' ? [[output.fileName, output] as const] : [],
        ),
      )
      for (const chunk of chunks.values()) {
        if (!chunk.isEntry && !chunk.isDynamicEntry) continue
        const direct = new Set(chunk.imports)
        const reached = new Set<string>()
        const pending = [...chunk.imports]
        while (pending.length > 0) {
          const fileName = pending.pop()!
          if (reached.has(fileName)) continue
          reached.add(fileName)
          pending.push(...(chunks.get(fileName)?.imports ?? []))
        }
        const hoisted = [...reached].filter(
          (fileName) =>
            chunks.has(fileName) && !direct.has(fileName) && fileName !== chunk.fileName,
        )
        if (hoisted.length === 0) continue
        const from = dirname(chunk.fileName)
        chunk.code += `\n${hoisted
          .map((fileName) => {
            const path = relative(from, fileName).split('\\').join(posix.sep)
            return `import${JSON.stringify(path.startsWith('.') ? path : `./${path}`)};`
          })
          .join('')}\n`
      }
    },
  }
}
