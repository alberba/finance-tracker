import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BUILD, SUITES } from './smoke.mjs'

// `bun run gate`: las comprobaciones de CONTRIBUTING antes de abrir la PR. Las pesadas van de una en
// una: juntas llegaban a 2,9 GB de memoria y dejaban sin CPU a los tests, que caducaban. Lint y tipos
// reutilizan lo que no ha cambiado (`.scratch/cache/`), así que repetir el gate cuesta sobre todo
// Vitest. Cada paso escribe su log en .scratch/gate/ y al final solo se enseña la cola de los que
// fallan.

const FAST = [
  ['deps', 'bun', ['run', 'check:deps']],
  ['docs', 'bun', ['run', 'check:docs']],
]
const HEAVY = [
  ['lint', 'bun', ['run', 'lint']],
  // Antes que vue-tsc: genera los tipos de `.astro/` que aquel lee.
  ['astro-check', 'bun', ['run', 'check:astro']],
  ['vue-tsc', 'bun', ['run', 'check:vue']],
  ['test', 'bun', ['run', 'test']],
]
// `--parallel` runs lint, types and tests at once, for a machine with nothing else to do (CI).
// `--smoke` adds the browser smoke to them: it waits for pages most of the time and leaves its CPU to
// the rest.
// `--since=<commit>` runs only the tests that what changed since then can break.
const PARALLEL = process.argv.includes('--parallel')
const SMOKE = process.argv.includes('--smoke')
const SINCE = process.argv.find((arg) => arg.startsWith('--since='))?.slice('--since='.length)
if (SINCE) HEAVY.splice(-1, 1, ['test', 'node', ['scripts/test-affected.mjs', SINCE]])
const LOGS = '.scratch/gate'
const TAIL = 40

/** @param {[name: string, command: string, args: string[], env?: Record<string, string>]} step */
export function step([name, command, args, env]) {
  const log = resolve(LOGS, `${name}.log`)
  const out = createWriteStream(log)
  const started = Date.now()
  return new Promise((done) => {
    let finished = false
    const finish = (code) => {
      if (finished) return
      finished = true
      out.end()
      const seconds = ((Date.now() - started) / 1000).toFixed(1)
      console.log(`${code === 0 ? 'ok  ' : 'FALLA'} ${name.padEnd(12)} ${seconds.padStart(5)} s`)
      done({ name, log, ok: code === 0 })
    }
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    })
    child.stdout.pipe(out, { end: false })
    child.stderr.pipe(out, { end: false })
    // Sin binario (p. ej. `bunx` fuera del PATH), `spawn` emite `error` y no siempre `close`
    // con código: sin esto el gate rompía con stack trace en vez de marcar el paso FALLA.
    child.on('error', () => finish(1))
    child.on('close', (code) => finish(code))
  })
}

/** The last lines of a log, without the blank ones a failing run leaves at the end. */
function tail(text, lines = TAIL) {
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}

async function run() {
  mkdirSync(LOGS, { recursive: true })
  const started = Date.now()
  const fast = await Promise.all(FAST.map(step))
  // Sin dependencias al día, lint, tipos y tests fallan por razones ajenas al cambio.
  const results = [...fast]
  if (fast.every((result) => result.ok)) {
    const inOrder = async (steps) => {
      for (const heavy of steps) results.push(await step(heavy))
    }
    const [lint, astro, types, test] = HEAVY
    if (!PARALLEL) await inOrder(HEAVY)
    else {
      await Promise.all([
        inOrder([lint]),
        inOrder([test]),
        // The build writes the types of `.astro/` that the checkers read: they start after it.
        inOrder(SMOKE ? [BUILD] : []).then(() =>
          Promise.all([
            inOrder([astro, types]),
            ...(SMOKE ? SUITES.map((suite) => inOrder([suite])) : []),
          ]),
        ),
      ])
    }
  }
  const failed = results.filter((result) => !result.ok)
  for (const { name, log } of failed) {
    console.log(
      `\n── ${name} (${log}) ──\n${tail(readFileSync(log, 'utf8'), process.env.CI ? 400 : TAIL)}`,
    )
  }
  const seconds = Math.round((Date.now() - started) / 1000)
  console.log(
    failed.length
      ? `\nGate en rojo (${seconds} s): ${failed.map((result) => result.name).join(', ')}. Logs completos en ${LOGS}/.`
      : `\nGate en verde (${seconds} s).`,
  )
  process.exitCode = failed.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await run()
}
