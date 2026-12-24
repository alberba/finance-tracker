import { createHash } from 'node:crypto'
import { readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import type { AstroIntegration } from 'astro'
import type { Plugin } from 'vite'

import { REPORTS_ROUTE } from '../../src/scripts/app/dashboard-section-routing'
import { SECTION_ROUTE_MAP } from '../../src/scripts/types'

const ROUTES: Record<string, string> = {
  '/': 'dashboard',
  [REPORTS_ROUTE]: 'reports',
  ...Object.fromEntries(
    Object.entries(SECTION_ROUTE_MAP).map(([section, route]) => [route, section]),
  ),
}

/**
 * Writes `build-files.json`, which `public/sw.js` reads to store a page only with every file it
 * starts with: what each file imports statically, and the section chunk each route opens on. The
 * section is a dynamic import, like pdfmake and Sentry: only the build knows which one a route needs.
 */
export function buildFiles(): AstroIntegration {
  const imports = new Map<string, string[]>()
  const sections: Record<string, string> = {}

  const readChunks: Plugin = {
    name: 'finance:build-files',
    apply: 'build',
    applyToEnvironment: (environment) => environment.name === 'client',
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).filter((output) => output.type === 'chunk')
      for (const chunk of chunks) {
        imports.set(
          `/${chunk.fileName}`,
          [...chunk.imports, ...(chunk.viteMetadata?.importedCss ?? [])].map((name) => `/${name}`),
        )
      }
      for (const [route, section] of Object.entries(ROUTES)) {
        const component = `/Neon${section[0].toUpperCase()}${section.slice(1)}Section.vue`
        const chunk = chunks.find(({ facadeModuleId }) => facadeModuleId?.endsWith(component))
        if (!chunk) throw new Error(`No chunk for the section of ${route} (${component})`)
        sections[route] = `/${chunk.fileName}`
      }
    },
  }

  return {
    name: 'build-files',
    hooks: {
      'astro:config:setup': ({ updateConfig }) => {
        updateConfig({ vite: { plugins: [readChunks] } })
      },
      'astro:build:done': ({ dir }) => {
        // Read from disk: the page's stylesheet comes from the server build.
        const files = Object.fromEntries(
          readdirSync(new URL('_astro/', dir))
            .sort()
            .map((name) => [`/_astro/${name}`, imports.get(`/_astro/${name}`) ?? []]),
        )
        const build = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16)
        writeFileSync(
          fileURLToPath(new URL('build-files.json', dir)),
          JSON.stringify({ build, files, sections }),
        )
      },
    },
  }
}
