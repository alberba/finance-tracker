#!/usr/bin/env -S node
/**
 * Migración de datos del Instrumento (#622, spec #626).
 *
 * Sobre una base ya pasada por `migrations/0001_instrumento_identidad.sql`:
 * fusiona los catálogos duplicados por (símbolo, mercado), reapunta cada
 * operación a su instrumento, rellena su cuenta destino obligatoria y
 * convierte los títulos iniciales/manuales en movimientos de apertura.
 * Después se aplica `0002_instrumento_obligatorio.sql` (al arrancar la app).
 *
 * Por defecto solo simula e imprime el plan; con `--execute` lo aplica en
 * una transacción, tras dejar una copia de la base. Es idempotente.
 *
 * Uso:
 *   bun run db:migrate-instruments --email=<email> --sqlite=/ruta/finance.sqlite
 *   bun run db:migrate-instruments --email=<email> --sqlite=/ruta/finance.sqlite --execute
 *   bun run db:migrate-instruments --user-id=<id> --sqlite=/ruta/finance.sqlite --execute
 *
 * Se lanza una vez por usuario, con la app parada, antes de desplegar el
 * código que exige la forma final. Ver el runbook en
 * `docs/operations/self-hosting.md`.
 */

import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { openLocalDb } from './lib/local-db'
import {
  applyInstrumentMigrationPlan,
  assertInstrumentMigrationExecutable,
  buildInstrumentMigrationPlan,
  formatInstrumentMigrationPlan,
} from './lib/instrument-migration'

const HELP = `
Uso: bun run db:migrate-instruments (--user-id=<id> | --email=<email>) [opciones]

Migra los datos de instrumentos de un usuario (#622). Por defecto solo simula.

Opciones:
  --sqlite=<ruta>   Base SQLite (por defecto: .data/finance-tracker.sqlite); debe existir
  --email=<email>      Usuario a migrar
  --user-id=<id>       Id del usuario a migrar
  --execute            Aplica el plan (por defecto solo simula)
  --dry-run            Fuerza la simulación
  --json               Emite el plan en JSON; el texto humano va a stderr
  --help               Muestra esta ayuda
`

export async function runMigrateInstrumentsCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      sqlite: { type: 'string', default: '.data/finance-tracker.sqlite' },
      email: { type: 'string' },
      'user-id': { type: 'string' },
      execute: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  })
  if (values.help) {
    console.log(HELP)
    return { executed: false }
  }
  const requestedUserId = values['user-id']?.trim()
  const requestedEmail = values.email?.trim()
  if (!requestedUserId && !requestedEmail) {
    throw new Error(
      'Pasa --email=<email> o --user-id=<id> explícitamente para seleccionar el usuario.',
    )
  }
  const dbPath = resolve(values.sqlite as string)
  if (!existsSync(dbPath)) throw new Error(`La base de datos no existe: ${dbPath}`)
  const { sqlite, close } = openLocalDb(dbPath)
  const log = values.json ? console.error : console.log
  try {
    sqlite.pragma('foreign_keys = ON')
    let userId = requestedUserId
    if (!userId) {
      const user = sqlite
        .prepare(`SELECT id FROM users WHERE lower(email) = lower(?)`)
        .get(requestedEmail) as { id: string } | undefined
      if (!user) throw new Error(`No se encontró ningún usuario con el email '${requestedEmail}'.`)
      userId = user.id
    }
    const plan = buildInstrumentMigrationPlan(sqlite, userId)
    log(formatInstrumentMigrationPlan(plan))
    const execute = Boolean(values.execute) && !values['dry-run']
    if (!execute) {
      log('\n[SIMULACIÓN] No se ha escrito nada. Para aplicar el plan, ejecuta con --execute.')
      if (values.json) console.log(JSON.stringify({ simulation: true, plan }, null, 2))
      return { plan, executed: false }
    }
    assertInstrumentMigrationExecutable(plan)
    const backupPath = `${dbPath}.antes-instrumentos-${new Date().toISOString().replace(/[:.]/g, '-')}`
    await sqlite.backup(backupPath)
    log(`\nCopia de seguridad escrita en ${backupPath}`)
    const report = applyInstrumentMigrationPlan(sqlite, userId, plan)
    log(
      `Catálogos fusionados: ${report.mergesApplied}; actualizados: ${report.catalogsUpdated}; ` +
        `instrumentos creados: ${report.instrumentsCreated}; movimientos reapuntados: ${report.movementsChanged}; ` +
        `aperturas creadas: ${report.openingsCreated}`,
    )
    if (values.json)
      console.log(JSON.stringify({ simulation: false, plan, report, backupPath }, null, 2))
    return { plan, executed: true, report, backupPath }
  } finally {
    close()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runMigrateInstrumentsCli(process.argv.slice(2)).catch((error) => {
    console.error(`\nError: ${(error as Error).message}`)
    process.exitCode = 1
  })
}
