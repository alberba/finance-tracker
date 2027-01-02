import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { step } from './gate.mjs'

// `bun run test:e2e:final [spec…]`: la pasada E2E de antes de la PR. `test:e2e` para al primer fallo,
// que es lo que se quiere al iterar; aquí se ejecutan todos y se dice cuáles fallaron y cuántos se
// quedaron sin ejecutar. La salida completa queda en .scratch/gate/e2e.log.

const REPORT = '.scratch/gate/e2e.json'

/**
 * What a Playwright JSON report says: the counts, and each failed case with the first line of its
 * error. A `skipped` case that no annotation asked for is one that never got to run.
 */
export function summarize(report) {
  const failed = []
  let notRun = 0
  const visit = (suite) => {
    for (const child of suite.suites ?? []) visit(child)
    for (const spec of suite.specs ?? [])
      for (const test of spec.tests) {
        if (test.status === 'unexpected') {
          const error = test.results.at(-1)?.errors?.[0]?.message ?? ''
          failed.push({
            where: `${spec.file}:${spec.line}`,
            title: spec.title,
            error: stripVTControlCharacters(error).split('\n')[0],
          })
        } else if (test.status === 'skipped' && !test.annotations?.length) notRun++
      }
  }
  for (const suite of report.suites) visit(suite)
  return { passed: report.stats.expected, failed, notRun, errors: report.errors?.length ?? 0 }
}

async function run(args) {
  mkdirSync('.scratch/gate', { recursive: true })
  rmSync(REPORT, { force: true })
  const result = await step([
    'e2e',
    'bunx',
    ['playwright', 'test', ...args, '--max-failures=0', '--reporter=list,json'],
    { PLAYWRIGHT_JSON_OUTPUT_FILE: resolve(REPORT) },
  ])
  process.exitCode = result.ok ? 0 : 1
  let report
  try {
    report = JSON.parse(readFileSync(REPORT, 'utf8'))
  } catch {
    return console.log(`Playwright no llegó a dar resultados: mira ${result.log}.`)
  }
  const { passed, failed, notRun, errors } = summarize(report)
  for (const { where, title, error } of failed) console.log(`\n  ${where} › ${title}\n    ${error}`)
  console.log(
    `\n${passed} pasan, ${failed.length} fallan, ${notRun} sin ejecutar${errors ? `, ${errors} errores fuera de los tests` : ''}. Log completo en ${result.log}.`,
  )
  if (notRun || errors) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await run(process.argv.slice(2))
}
