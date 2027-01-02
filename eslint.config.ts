import css from '@eslint/css'
import js from '@eslint/js'
import prettierConfig from 'eslint-config-prettier'
import astro from 'eslint-plugin-astro'
import vue from 'eslint-plugin-vue'
import globals from 'globals'
import { defineConfig } from 'eslint/config'
import { tailwind4 } from 'tailwind-csstree'
import tseslint from 'typescript-eslint'

import { bannedTerms } from './scripts/lib/eslint-banned-terms'
import { designBoundary } from './scripts/lib/eslint-design-boundary'
import { domainBoundary } from './scripts/lib/eslint-domain-boundary'
import { spacing } from './scripts/lib/eslint-spacing'
import { movementType } from './scripts/lib/eslint-transaction-type'
import { withVueStyleBlocks } from './scripts/lib/eslint-vue-style-blocks'
import { typedLintFiles, typedLintProgram } from './scripts/lib/typed-lint-files.mjs'

const sharedGlobals = {
  ...globals.browser,
  ...globals.node,
}

const scriptFiles = ['**/*.{js,mjs,cjs,ts,mts,cts}', '**/*.astro/*.js', '**/*.astro/*.ts']
const vueFiles = ['**/*.vue']

const typedFiles = typedLintFiles()
// `scripts/lint.mjs` lints these files on their own, with a program that holds only what they import:
// the project service loads the tests and scripts too, four times the work.
const typedParserOptions = process.env.LINT_TYPED_ONLY
  ? { programs: [typedLintProgram(typedFiles)] }
  : { projectService: true }

const scopedTsConfigs = tseslint.configs.recommended.map((config) => ({
  ...config,
  files: scriptFiles,
}))
const scopedVueConfigs = vue.configs['flat/recommended'].map((config) => ({
  ...config,
  files: vueFiles,
}))

export default defineConfig([
  {
    ignores: [
      'dist/**',
      '.astro/**',
      '.scratch/**',
      'node_modules/**',
      'playwright-report/**',
      'playwright-report-*/**',
      'test-results/**',
      'test-results-*/**',
      // Nested git worktrees under `.claude/worktrees/**` each carry their
      // own `tsconfig.json`, which confuses typescript-eslint's automatic
      // project-root detection (it sees two candidate `tsconfigRootDir`s and
      // refuses to guess) once one exists alongside this repo. They're
      // scratch checkouts, not part of this project's source tree.
      '.claude/worktrees/**',
    ],
  },
  {
    files: scriptFiles,
    languageOptions: {
      globals: sharedGlobals,
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: scriptFiles,
    ...js.configs.recommended,
  },
  ...scopedTsConfigs,
  ...astro.configs['flat/recommended'],
  ...scopedVueConfigs,
  {
    // Lints each SFC `<style>` block with the CSS config below, on top of the
    // Vue processor.
    files: vueFiles,
    processor: withVueStyleBlocks(vue.processors.vue),
  },
  {
    files: vueFiles,
    languageOptions: {
      globals: sharedGlobals,
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: ['.vue'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.css'],
    plugins: {
      css,
    },
    language: 'css/css',
    languageOptions: {
      customSyntax: tailwind4,
    },
    extends: ['css/recommended'],
    rules: {
      // Design tokens (var(--primary), --line, …) live in global.css :root and
      // are consumed across files; the rule can't resolve them cross-file.
      'css/no-invalid-properties': ['error', { allowUnknownVariables: true }],
    },
  },
  {
    // The retired model vocabulary never comes back in code (#614, #615);
    // the only exemption is third-party URL segments, inside the rule itself.
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,vue,astro}'],
    plugins: { 'banned-terms': bannedTerms },
    rules: { 'banned-terms/no-banned-terms': 'error' },
  },
  {
    // Shared code (domain, sync, stores, libs…) never imports the design (src/neon).
    files: ['src/**/*.{js,mjs,cjs,ts,mts,cts,vue,astro}'],
    plugins: { 'design-boundary': designBoundary },
    rules: { 'design-boundary/no-shared-to-design-imports': 'error' },
  },
  {
    // The financial model depends on nothing of the app.
    files: ['src/domain/**/*.ts'],
    plugins: { 'domain-boundary': domainBoundary },
    rules: { 'domain-boundary/no-domain-to-app-imports': 'error' },
  },
  {
    // Decisions by movement type live in tables (#629): no comparison with a
    // type literal.
    files: ['src/**/*.ts', 'src/**/*.vue'],
    ignores: ['**/*.astro/**'],
    plugins: { 'movement-type': movementType },
    rules: { 'movement-type/no-type-literal-comparison': 'error' },
  },
  {
    // Margins, paddings, gaps and offsets name a token (DESIGN.md, Espaciado).
    files: ['src/**/*.{ts,vue,astro}'],
    ignores: ['**/*.astro/**'],
    plugins: { spacing },
    rules: { 'spacing/no-loose-spacing': 'error' },
  },
  {
    // The rule reads types only to compare with 'investment', so only the TypeScript files that do
    // it load the program, and `scripts/lint.mjs` keeps the result of the others. Vue files get its syntactic
    // checks only: loading them into the program makes the lint nine times slower.
    files: typedFiles,
    languageOptions: { parserOptions: typedParserOptions },
  },
  {
    files: ['tests/e2e/**/*.spec.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='page'][callee.property.name='reload']",
          message:
            'Usa `tracker.reload()`: espera a `html[data-finance-ready]` antes de navegar. Un `page.reload()` a pelo da fallos que parecen lentitud de compilación.',
        },
        {
          selector: "CallExpression[callee.property.name='waitForTimeout']",
          message:
            'Prohibido `waitForTimeout` (TESTING_STANDARDS.md): espera una respuesta, una URL, un locator o una señal explícita de la app.',
        },
      ],
    },
  },
  prettierConfig,
])
