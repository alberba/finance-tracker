/**
 * Regenera `src/data/demo-bootstrap.json` desde la semilla demo (#606).
 *
 * Uso puntual: `bunx tsx scripts/generate-demo-bootstrap.ts`
 * El demo carga al arrancar el fichero generado, llevado a la fecha de hoy; la
 * semilla solo queda como fuente de generación y oráculo del test de comparación.
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDemoBootstrap } from './lib/demo-bootstrap'

const target = join(dirname(fileURLToPath(import.meta.url)), '../src/data/demo-bootstrap.json')
const bootstrap = buildDemoBootstrap()
writeFileSync(target, `${JSON.stringify(bootstrap, null, 2)}\n`)
console.log(`Escrito ${target}`)
