import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

/** The movement type that also names an account kind: only comparing with it needs types. */
export const SHARED_LITERAL = 'investment'

const COMPARISON = new RegExp(
  `[!=]=[\\s(]*['"\`]${SHARED_LITERAL}['"\`]|['"\`]${SHARED_LITERAL}['"\`][\\s)]*[!=]=`,
)

/**
 * The TypeScript files where `movement-type/no-type-literal-comparison` can depend on a type, and so
 * on other files. The rest are linted without a program and their result can be kept.
 */
export function typedLintFiles() {
  return globSync('src/**/*.ts').filter((file) => COMPARISON.test(readFileSync(file, 'utf8')))
}

/** A program with those files and what they import, with the options of `tsconfig.json`. */
export function typedLintProgram(files) {
  const { config } = ts.readConfigFile('tsconfig.json', ts.sys.readFile)
  const { options } = ts.parseJsonConfigFileContent(
    { ...config, files, include: [] },
    ts.sys,
    resolve('.'),
  )
  return ts.createProgram([...files.map((file) => resolve(file)), resolve('src/env.d.ts')], options)
}
