import { formatMoney, formatNumber } from '../../../lib/format'
import type { IntegrationPreview } from '../../../domain/integrations/types'
import type { OutboxEntry } from '../../../lib/client/outbox'
import type { SyncEntityType } from '../../../lib/server/sync/command-schemas'
import { providerDisplayName } from '../../providers'

// Presentation of Datos (artboard «Datos · 2560 px», #446):
// what an export contains, the state of the sync with its queue, the steps of
// the import flow and what a provider preview will do. Pure: the section reads
// the stores and hands the values in.

/** One piece of a sentence: the figures go in Unbounded. */
export interface ContentPart {
  text: string
  figure: boolean
}

function count(value: number, one: string, many: string): string {
  return value === 1 ? one : many
}

/** The toggle of the queue under the sync line. */
export function queueToggleLabel(open: boolean, pendingCount: number): string {
  if (pendingCount === 1) return open ? 'Ocultar el cambio pendiente' : 'Ver el cambio pendiente'
  return open ? 'Ocultar cambios pendientes' : `Ver los ${pendingCount} cambios pendientes`
}

export interface QueueRow {
  key: number
  kind: string
  text: string
  act: string
}

const ENTITY_KIND: Record<SyncEntityType, string> = {
  account: 'Cuenta',
  category: 'Categoría',
  transaction: 'Movimiento',
  subscription: 'Suscripción',
  recurringRule: 'Regla recurrente',
  pendingMovement: 'Por confirmar',
  budgetEntry: 'Presupuesto',
  goal: 'Objetivo',
  contribution: 'Aporte',
  userInstrument: 'Activo',
  wealthSnapshot: 'Patrimonio',
  stockeventsMapping: 'Stock Events',
  stockeventsCashEntry: 'Stock Events',
}

const ACTION_LABEL: Record<string, string> = {
  create: 'Crear',
  update: 'Editar',
  remove: 'Eliminar',
  settingsUpdate: 'Editar',
  noop: '—',
  confirmOccurrence: 'Confirmar',
}

function textOf(record: Record<string, unknown> | undefined, key: string): string | null {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** «Mercadona · 64,32 €» for a movement, the name for anything else that has one. */
function queueText(entry: OutboxEntry, kind: string, currency: string): string {
  const { command } = entry
  if (command.action === 'settingsUpdate') return 'Preferencias'
  if (command.action === 'noop') return 'Sin cambios'
  const fields =
    command.action === 'create'
      ? command.data
      : command.action === 'update'
        ? command.patch
        : command.action === 'confirmOccurrence'
          ? command.transaction
          : undefined
  const title = textOf(fields, 'description') ?? textOf(fields, 'name')
  const amount = fields?.['amount']
  const money = typeof amount === 'number' ? formatMoney(amount, currency) : null
  return [title ?? (money ? null : kind), money].filter(Boolean).join(' · ') || kind
}

/** What waits in the outbox, in the order it will be sent. */
export function queueRows(entries: readonly OutboxEntry[], currency: string): QueueRow[] {
  return entries.map((entry) => {
    const { command } = entry
    const kind =
      command.action === 'settingsUpdate'
        ? 'Ajustes'
        : command.action === 'noop'
          ? 'Sistema'
          : (ENTITY_KIND[
              command.action === 'confirmOccurrence' ? 'transaction' : command.entityType
            ] ?? 'Cambio')
    return {
      key: entry.seq,
      kind,
      text: queueText(entry, kind, currency),
      act: ACTION_LABEL[command.action] ?? 'Editar',
    }
  })
}

export type ImportOrigin = 'json' | string

export type ImportStep = 'origin' | 'review' | 'done'

export function importStepLabel(step: ImportStep): string {
  if (step === 'origin') return 'Paso 1 de 2 · Elige de dónde viene'
  return step === 'review' ? 'Paso 2 de 2 · Revisa antes de confirmar' : 'Listo'
}

export interface IntegrationPreviewSummary {
  /** Everything the preview found, new or not. */
  found: number
  /** Already imported: skipped. */
  duplicates: number
  /** Not imported yet; these are the ones «Importar» brings. */
  fresh: number
  incompatible: number
}

export function integrationPreviewSummary(preview: IntegrationPreview): IntegrationPreviewSummary {
  const compatible = preview.operations.filter(
    (operation) => operation.compatibility !== 'incompatible',
  )
  const duplicates = compatible.filter((operation) => operation.alreadyImported).length
  return {
    found: compatible.length,
    duplicates,
    fresh: compatible.length - duplicates,
    incompatible: preview.operations.length - compatible.length,
  }
}

/** «Hemos encontrado 148 movimientos, 6 duplicados.» as parts, so the figures can be painted apart. */
export function integrationPreviewHeadline(summary: IntegrationPreviewSummary): ContentPart[] {
  return [
    { text: 'Hemos encontrado ', figure: false },
    { text: formatNumber(summary.found), figure: true },
    { text: ` ${count(summary.found, 'movimiento', 'movimientos')}, `, figure: false },
    { text: formatNumber(summary.duplicates), figure: true },
    { text: ` ${count(summary.duplicates, 'duplicado', 'duplicados')}.`, figure: false },
  ]
}

/** The line under the headline: what comes in and what is left out. */
export function integrationPreviewDetail(summary: IntegrationPreviewSummary): string {
  const fresh = `${formatNumber(summary.fresh)} ${count(summary.fresh, 'es nuevo', 'son nuevos')}`
  const skipped =
    summary.duplicates === 0
      ? ''
      : summary.duplicates === 1
        ? ' El duplicado ya estaba importado y se omite.'
        : ` Los ${formatNumber(summary.duplicates)} duplicados ya estaban importados y se omiten.`
  const incompatible =
    summary.incompatible === 0
      ? ''
      : ` ${formatNumber(summary.incompatible)} ${count(summary.incompatible, 'es incompatible y no se importa', 'son incompatibles y no se importan')}.`
  return `${fresh}.${skipped}${incompatible}`
}

/** Text of the confirm button: «Importar 142». */
export function integrationConfirmLabel(summary: IntegrationPreviewSummary): string {
  return `Importar ${formatNumber(summary.fresh)}`
}

/** What the flow says once an import ends. */
export interface ImportResult {
  title: string
  text: string
}

export function jsonImported(reloads: boolean): ImportResult {
  return {
    title: 'JSON importado correctamente.',
    text: reloads
      ? 'La app se recarga con los datos de la copia.'
      : 'Ya tienes los datos de la copia.',
  }
}

export function integrationImported(imported: number, duplicates: number): ImportResult {
  return {
    title: `Importados ${formatNumber(imported)} movimientos.`,
    text:
      duplicates > 0
        ? `Los ${formatNumber(duplicates)} duplicados se han omitido.`
        : 'Los encontrarás en Movimientos e Inversión.',
  }
}

/** The note on the Importar tile: «Última importación: hoy, 142 movimientos de …». */
export function lastImportNote(origin: ImportOrigin, imported = 0, label?: string): string {
  return origin === 'json'
    ? 'Última importación: hoy, JSON importado correctamente.'
    : `Última importación: hoy, ${formatNumber(imported)} ${count(imported, 'movimiento', 'movimientos')} de ${label ?? providerDisplayName(origin)}.`
}
