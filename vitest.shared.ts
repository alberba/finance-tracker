import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestProjectInlineConfiguration } from 'vitest/config'

/** What replaces modules for the rest of the worker, and so needs a worker of its own. */
const REPLACES_MODULES = /\bvi\.(?:mock|doMock|hoisted|resetModules)\(/

function testFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.test.ts'))
    .map((file) => join(root, file))
}

/**
 * A test layer as two projects. A worker per file costs about two thirds of the suite's CPU (each one
 * loads Vue, Effect and the stores again), so files share workers, except those that replace
 * modules: they go to `<name>-isolated`. The split is read from the files, with no list to keep.
 * `--project '<name>*'` runs the whole layer.
 */
export function layer(
  name: string,
  { plugins, test }: TestProjectInlineConfiguration,
): TestProjectInlineConfiguration[] {
  const isolated = testFiles(`tests/${name}`).filter((file) =>
    REPLACES_MODULES.test(readFileSync(file, 'utf8')),
  )
  const common = { globals: true, clearMocks: true, restoreMocks: true, ...test }
  return [
    {
      plugins,
      test: {
        ...common,
        name,
        include: [`tests/${name}/**/*.test.ts`],
        exclude: isolated,
        isolate: false,
      },
    },
    { plugins, test: { ...common, name: `${name}-isolated`, include: isolated } },
  ]
}
