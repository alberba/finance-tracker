/**
 * Regenera `src/data/demo-bootstrap.json` desde la semilla demo (#606).
 *
 * Uso puntual: `bunx tsx scripts/generate-demo-bootstrap.ts`
 * El fichero generado es el que el demo carga al arrancar; la semilla solo
 * queda como fuente de generación y oráculo del test de comparación.
 */
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDemoSeed } from '../src/data/demo-seed'
import { buildDemoBootstrap, DEMO_BOOTSTRAP_DATE } from './lib/demo-bootstrap'

const target = join(dirname(fileURLToPath(import.meta.url)), '../src/data/demo-bootstrap.json')
const bootstrap = buildDemoBootstrap(buildDemoSeed(new Date(DEMO_BOOTSTRAP_DATE)))
writeFileSync(target, `${JSON.stringify(bootstrap, null, 2)}\n`)
console.log(`Escrito ${target}`)
