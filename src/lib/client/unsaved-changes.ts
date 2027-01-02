import { MONTHS, asMonth, atMonth } from '../month'
import { type State } from '../../domain/model'
import type { SyncCommandInput, SyncEntityType } from '../server/sync/command-schemas'
import { STATE_COLLECTIONS } from './sync-read-model'

/** A change the server refused for good: it is no longer in the queue nor on screen. */
export interface UnsavedChange {
  /** The row it was about, so several refusals over one count once. */
  key: string
  /** What was being created; absent when it changed something that already existed. */
  created?: SyncEntityType
  /** How the person knows it; absent when nothing of its own names it. */
  name?: string
  /** Why, in the server's words. */
  reason?: string
}

const CREATED_NAMES: Partial<Record<SyncEntityType, readonly [one: string, many: string]>> = {
  transaction: ['un movimiento', 'movimientos'],
  account: ['una cuenta', 'cuentas'],
  category: ['una categoría', 'categorías'],
  subscription: ['una suscripción', 'suscripciones'],
  recurringRule: ['una regla', 'reglas'],
  goal: ['un objetivo', 'objetivos'],
}
const CHANGE_NAMES = ['un cambio', 'cambios'] as const
const MAX_NAMED = 3
const MAX_NAME_LENGTH = 40

function shorten(name: string): string {
  const letters = [...name]
  if (letters.length <= MAX_NAME_LENGTH) return name
  return `${letters.slice(0, MAX_NAME_LENGTH).join('').trimEnd()}…`
}
/** Identifies a row among the ones of every type. */
export const rowKey = (entityType: string, id: unknown): string => `${entityType}:${String(id)}`
const LIST = new Intl.ListFormat('es')

/** How the person knows a row: as it is on screen, with `fields` on top when it has not got there. */
export function rowName(
  entityType: string,
  id: unknown,
  state: State,
  fields?: Record<string, unknown>,
): string | undefined {
  const rows = STATE_COLLECTIONS[entityType as SyncEntityType]?.(state) as
    Array<Record<string, unknown>> | undefined
  // An instrument is addressed by the row that tracks it, not by its own.
  const shown = rows?.find((item) => (item.trackingId ?? item.id) === id)
  const row = { ...shown, ...fields }
  const month = entityType === 'wealthSnapshot' ? asMonth(row.month) : null
  const name =
    row.name ||
    row.description ||
    row.symbol ||
    (month && `cierre de ${atMonth(MONTHS, month).toLowerCase()}`) ||
    state.categories.find((category) => category.id === row.categoryId)?.name
  return name ? String(name) : undefined
}

/**
 * Describes a refused command. `removedNames` are the names of the rows another device removed,
 * by `rowKey`: an edit of one no longer finds it on screen.
 */
export function unsavedChange(
  command: SyncCommandInput,
  state: State,
  removedNames: ReadonlyMap<string, string>,
  reason?: string,
): UnsavedChange {
  if (command.action === 'confirmOccurrence') {
    const { transaction } = command
    return {
      key: rowKey('transaction', transaction.id),
      created: 'transaction',
      name: rowName('transaction', transaction.id, state, transaction),
      reason,
    }
  }
  if (!('entityType' in command)) return { key: command.action, name: 'Configuración', reason }
  const { entityType } = command
  const [id, fields, created] =
    command.action === 'create'
      ? [command.data.id, command.data, entityType]
      : [command.entityId, command.action === 'update' ? command.patch : undefined]
  // A rule generates its occurrences: refusing both is one thing the person did.
  const ruleId = created === 'pendingMovement' && fields?.recurringRuleId
  const key = ruleId ? rowKey('recurringRule', ruleId) : rowKey(entityType, id)
  return {
    key,
    created,
    name: rowName(entityType, id, state, fields) ?? removedNames.get(key),
    reason,
  }
}

/** Adds refusals to the ones already told, each row once: as first told, plus its name if missing. */
export function addUnsaved(
  told: readonly UnsavedChange[],
  refused: readonly UnsavedChange[],
): UnsavedChange[] {
  const byRow = new Map(told.map((change) => [change.key, change]))
  for (const change of refused) {
    const first = byRow.get(change.key)
    byRow.set(change.key, first ? { ...first, name: first.name ?? change.name } : change)
  }
  return [...byRow.values()]
}

/** One sentence with how many changes were lost and which; for only one, also why. */
export function unsavedNotice(changes: readonly UnsavedChange[]): string {
  if (changes.length === 0) return ''
  const [{ created, reason }] = changes
  const alike = created && changes.every((change) => change.created === created)
  const [one, many] = (alike && CREATED_NAMES[created]) || CHANGE_NAMES
  const single = changes.length === 1
  const count = single ? `No se ha guardado ${one}` : `No se han guardado ${changes.length} ${many}`
  const named = changes
    .flatMap((change) => (change.name ? shorten(change.name) : []))
    .slice(0, MAX_NAMED)
  const rest = changes.length - named.length
  const which = LIST.format(rest > 0 ? [...named, `${rest} más`] : named)
  const why =
    single && reason ? ` (${reason[0].toLowerCase()}${reason.slice(1).replace(/\.$/, '')})` : ''
  const text = `${count}${named.length > 0 ? `: ${which}` : ''}${why}`
  return text.endsWith('…') ? text : `${text}.`
}
