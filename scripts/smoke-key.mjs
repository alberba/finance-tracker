import { fingerprint } from './lib/fingerprint.mjs'

// What the smoke run reads: the app and the browser suites, not the prose or the Vitest tests.
console.log(
  fingerprint(
    [
      '.',
      ...['*.md', 'docs', '.claude', '.agents', '.codex', '.vscode', '.impeccable'],
      ...['tests/unit', 'tests/component', 'tests/integration', 'vitest*', 'eslint.config.ts'],
      ...['compose*.yaml', 'Dockerfile', 'orca.yaml'],
    ].map((path, index) => (index ? `:!${path}` : path)),
  ),
)
