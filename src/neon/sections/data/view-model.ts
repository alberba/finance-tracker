import type { DataSummaryViewModel } from '../../../domain/data/view-model'
import { formatMoney, formatNumber } from '../../../lib/format'
import type { IntegrationPreview } from '../../../lib/integration-types'
import type { OutboxEntry } from '../../../lib/client/outbox'
import type { SyncEntityType } from '../../../lib/server/sync/command-schemas'
import type { SyncStatus } from '../../../stores/sync'
import { providerDisplayName } from '../../providers'

// Presentation of Datos (artboard «Datos · 2560 px», #446):
// what an export contains, the state of the sync with its queue, the steps of
// the import flow and what a provider preview will do. Pure: the section reads
// the stores and hands the values in.

/** One piece of the sentence under «Exportar»: the figures go in Unbounded. */
export interface ContentPart {
  text: string
  figure: boolean
}

function count(value: number, one: string, many: string): string {
  return value === 1 ? one : many
}

/**
 * «Contiene 1.214 movimientos, 38 snapshots y 24 aportes.» as parts, so the
 * figures can be painted apart from the words around them.
 */
export function exportContents(summary: DataSummaryViewModel): ContentPart[] {
  const items = [
    { value: summary.totalTransactions, one: 'movimiento', many: 'movimientos' },
    { value: summary.totalSnapshots, one: 'snapshot', many: 'snapshots' },
    { value: summary.totalContributions, one: 'aporte', many: 'aportes' },
  ]
  const parts: ContentPart[] = [{ text: 'Contiene ', figure: false }]
  items.forEach((item, index) => {
    const separator = index === 0 ? '' : index === items.length - 1 ? ' y ' : ', '
    if (separator) parts.push({ text: separator, figure: false })
    parts.push({ text: formatNumber(item.value), figure: true })
    parts.push({ text: ` ${count(item.value, item.one, item.many)}`, figure: false })
  })
  parts.push({ text: '.', figure: false })
  return parts
}

export type SyncDot = 'ok' | 'pending' | 'idle'

export interface SyncView {
  /** «Sincronizado», «Sin conexión»… */
  label: string
  /** «(2 pendientes) · hace 12 s» */
  meta: string
  dot: SyncDot
  /** The label of the «Sincronizar ahora» button. */
  button: string
  /** False while it syncs, offline or in the demo, which has nothing to sync with. */
  canSync: boolean
  /** The figure under the status and the words that follow it. */
  pending: { figure: string; word: string }
}

export interface SyncInput {
  demo: boolean
  online: boolean
  status: SyncStatus
  pendingCount: number
  lastCheckedAt: number | null
  now: number
}

/** «hace 12 s», «hace 3 min», «hace 2 h»; null before the first check. */
export function sinceLabel(at: number | null, now: number): string | null {
  if (at === null) return null
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return `hace ${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `hace ${minutes} min`
  return `hace ${Math.round(minutes / 60)} h`
}

/** A cycle can start when there is a connection and none is running. */
export function canSyncNow(online: boolean, status: SyncStatus): boolean {
  return online && status !== 'syncing'
}

export function pendingWord(pendingCount: number): string {
  if (pendingCount === 0) return 'nada pendiente'
  return pendingCount === 1 ? 'cambio pendiente' : 'cambios pendientes'
}

/**
 * The mobile toggle under the sync line (artboard «Datos · móvil · Pixel 10»):
 * the queue stays folded until asked for.
 */
export function queueToggleLabel(open: boolean, pendingCount: number): string {
  if (pendingCount === 1) return open ? 'Ocultar el cambio pendiente' : 'Ver el cambio pendiente'
  return open ? 'Ocultar cambios pendientes' : `Ver los ${pendingCount} cambios pendientes`
}

function pendingLabel(pendingCount: number): string {
  return pendingCount === 1 ? '1 pendiente' : `${pendingCount} pendientes`
}

export function syncView(input: SyncInput): SyncView {
  const { demo, online, status, pendingCount } = input
  const pending = { figure: formatNumber(pendingCount), word: pendingWord(pendingCount) }
  if (demo) {
    return {
      label: 'Sin sincronización',
      meta: 'Modo demo: tus datos viven en este navegador.',
      dot: 'idle',
      button: 'Sincronizar ahora',
      canSync: false,
      pending,
    }
  }
  const since = sinceLabel(input.lastCheckedAt, input.now)
  const meta = [pendingCount > 0 ? `(${pendingLabel(pendingCount)})` : null, since]
    .filter(Boolean)
    .join(' · ')
  const syncing = status === 'syncing'
  const label = !online
    ? 'Sin conexión'
    : syncing
      ? 'Sincronizando…'
      : status === 'error'
        ? 'No se pudo sincronizar'
        : pendingCount > 0
          ? 'Pendiente de enviar'
          : 'Sincronizado'
  return {
    label,
    meta,
    dot: !online || syncing ? 'idle' : pendingCount > 0 || status === 'error' ? 'pending' : 'ok',
    button: syncing ? 'Sincronizando…' : 'Sincronizar ahora',
    canSync: canSyncNow(online, status),
    pending,
  }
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
}

function textOf(record: Record<string, unknown> | undefined, key: string): string | null {
  const value = record?.[key]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** «Mercadona · 64,32 €» for a movement, the name for anything else that has one. */
function queueText(entry: OutboxEntry, kind: string): string {
  const { command } = entry
  if (command.action === 'settingsUpdate') return 'Preferencias'
  if (command.action === 'noop') return 'Sin cambios'
  const fields =
    command.action === 'create'
      ? command.data
      : command.action === 'update'
        ? command.patch
        : undefined
  const title = textOf(fields, 'description') ?? textOf(fields, 'name')
  const amount = fields?.['amount']
  const money = typeof amount === 'number' ? formatMoney(amount) : null
  return [title ?? (money ? null : kind), money].filter(Boolean).join(' · ') || kind
}

/** What waits in the outbox, in the order it will be sent. */
export function queueRows(entries: readonly OutboxEntry[]): QueueRow[] {
  return entries.map((entry) => {
    const { command } = entry
    const kind =
      command.action === 'settingsUpdate'
        ? 'Ajustes'
        : command.action === 'noop'
          ? 'Sistema'
          : (ENTITY_KIND[command.entityType] ?? 'Cambio')
    return {
      key: entry.seq,
      kind,
      text: queueText(entry, kind),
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
  /** Fresh ones that look like a movement of yours and need a choice. */
  toResolve: number
  incompatible: number
}

type PreviewOperation = IntegrationPreview['operations'][number]

/** New to the app but alike a movement of yours: the person chooses create or link. */
export function needsResolution(operation: PreviewOperation): boolean {
  return (
    operation.compatibility !== 'incompatible' &&
    !operation.alreadyImported &&
    operation.candidates.length > 0
  )
}

export function integrationPreviewSummary(preview: IntegrationPreview): IntegrationPreviewSummary {
  const compatible = preview.operations.filter(
    (operation) => operation.compatibility !== 'incompatible',
  )
  const duplicates = compatible.filter((operation) => operation.alreadyImported).length
  const toResolve = compatible.filter(needsResolution).length
  return {
    found: compatible.length,
    duplicates,
    fresh: compatible.length - duplicates,
    toResolve,
    incompatible: preview.operations.length - compatible.length,
  }
}

/** «Hemos encontrado 148 movimientos, 6 duplicados.» split in parts like the export one. */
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
