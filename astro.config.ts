import { createHash } from 'node:crypto'
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AstroIntegration } from 'astro'
import { defineConfig } from 'astro/config'
import node from '@astrojs/node'

import tailwindcss from '@tailwindcss/vite'

import vue from '@astrojs/vue'

import svgLoader from 'vite-svg-loader'

import { sentryAstro as sentry } from '@sentry/astro/integration'

import { hoistTransitiveImports } from './scripts/lib/vite-hoist-transitive-imports'
import { precompressDirectory } from './server/precompress.mjs'

const require = createRequire(import.meta.url)
const sqlitePath = resolve(process.env.SQLITE_PATH ?? '.data/finance.sqlite')
// The browser suites build on every source change: they skip what only a deploy needs.
const isTestBuild = Boolean(process.env.PLAYWRIGHT_BUILD_DIR)
const oauthNetwork = process.env.AUTH_E2E_NETWORK === 'true'
const oauthNetworkAliases = oauthNetwork
  ? [
      {
        find: /^@better-fetch\/fetch$/,
        replacement: resolve('tests/e2e/authentication/oauth-fetch.mjs'),
      },
      {
        find: 'authentication-external-fetch',
        replacement: require
          .resolve('@better-fetch/fetch', { paths: [dirname(require.resolve('better-auth'))] })
          .replace('index.cjs', 'index.js'),
      },
    ]
  : []

/**
 * `astro dev` reads the worktree's `.dev.vars` into the process environment,
 * which is where the server reads its configuration. Variables already set
 * (Docker's `.env.selfhost`, a launcher's `PORT`) win.
 */
const devVars: AstroIntegration = {
  name: 'finance-tracker:dev-vars',
  hooks: {
    'astro:config:setup': ({ command }) => {
      if (command === 'dev' && existsSync('.dev.vars')) process.loadEnvFile('.dev.vars')
    },
  },
}

export default defineConfig({
  output: 'server',
  outDir: process.env.PLAYWRIGHT_BUILD_DIR,

  devToolbar: {
    enabled: false,
  },

  adapter: node({ mode: 'standalone' }),

  server: {
    host: true,
    port: 4321,
  },

  vite: {
    // Test builds/auth dev must not invalidate the developer's running Vite cache.
    cacheDir: process.env.PLAYWRIGHT_VITE_CACHE_DIR,
    // Discovering these during hydration replaces Vue's shared chunks mid-page.
    optimizeDeps: {
      include: [
        '@better-auth/passkey/client',
        '@sentry/astro',
        '@sentry/browser',
        'better-auth/client',
        'better-auth/client/plugins',
        'pinia',
        'zod',
      ],
    },
    server: {
      // Runtime and test artifacts change while the dev server is serving
      // requests: SQLite WAL files and Playwright's reports and traces. Watching them made Vite reload the app mid-request, which
      // surfaced as intermittent "fetch failed" errors.
      watch: {
        ignored: [
          `${sqlitePath}`,
          `${sqlitePath}-wal`,
          `${sqlitePath}-shm`,
          `${sqlitePath}-journal`,
          '**/.scratch/**',
          '**/.data/**',
          '**/blob-report/**',
          '**/blob-report-*/**',
          '**/playwright-report/**',
          '**/playwright-report-*/**',
        ],
      },
    },
    resolve: {
      alias: oauthNetworkAliases,
    },
    // The aliases only reach code Vite bundles: the authentication E2E build
    // bundles Better Auth so its provider calls go through the simulated network.
    ssr: oauthNetwork ? { noExternal: [/^better-auth/, /^@better-auth\//] } : {},
    envPrefix: ['PUBLIC_', 'AUTH_TEST_PORT'],
    plugins: [tailwindcss(), svgLoader(), hoistTransitiveImports()],
  },

  integrations: [
    devVars,
    {
      // `public/sw.js` stores a page only with every file of its build.
      name: 'build-files',
      hooks: {
        'astro:build:done': ({ dir }) => {
          const files = readdirSync(new URL('_astro/', dir))
            .sort()
            .map((name) => `/_astro/${name}`)
          const build = createHash('sha256').update(files.join()).digest('hex').slice(0, 16)
          writeFileSync(new URL('build-files.json', dir), JSON.stringify({ build, files }))
        },
      },
    },
    {
      // `server/node.mjs` serves these `.br`/`.gz` siblings instead of compressing per request.
      name: 'precompress-client-files',
      hooks: {
        'astro:build:done': async ({ dir, logger }) => {
          const { files, bytes, brotliBytes } = await precompressDirectory(fileURLToPath(dir), {
            fast: isTestBuild,
          })
          logger.info(
            `${files} files: ${Math.round(bytes / 1024)} kB → ${Math.round(brotliBytes / 1024)} kB brotli`,
          )
        },
      },
    } satisfies AstroIntegration,
    vue({
      appEntrypoint: '/src/vue-app',
    }),
    sentry({
      project: 'finance-tracker',
      org: 'alberba',
      authToken: process.env.SENTRY_AUTH_TOKEN,
      sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
      release: { create: Boolean(process.env.SENTRY_AUTH_TOKEN) },
      telemetry: false,
      // Carga diferida del SDK de cliente: ver `sentry.client.deferred.js`.
      clientInitPath: 'sentry.client.deferred.js',
      // Server-side Sentry is initialized by the middleware on the first request
      // (`initServerErrorTracking`), with the privacy options of `sentry-options.ts`.
      enabled: { client: true, server: false },
      autoInstrumentation: { requestHandler: false },
    }),
  ],
})
