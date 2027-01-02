import type { ReportEntry, ReportIssueRef } from '../../../domain/reports/report-entry'
import { describeReportStatus, issueStateWord } from '../../../domain/reports/report-status'
import {
  parseReportMarkdown,
  type BlockNode,
  type InlineNode,
} from '../../../domain/reports/report-markdown'
import { formatDayMonth, formatLongDate, formatShortDate } from '../../../lib/format'

// The texts and states the rows and the open report paint. The wording of a status
// comes from `describeReportStatus`; this file only decides what each one says around it.

/** The mark of a row: what it says, in `NeonReportSign`. */
export type ReportSign = 'new' | 'open' | 'done' | 'dropped' | 'closed'

function signOf(state: ReportIssueRef | null): ReportSign {
  if (state?.state === 'OPEN') return 'open'
  if (state?.stateReason === 'COMPLETED') return 'done'
  return state?.stateReason === 'NOT_PLANNED' ? 'dropped' : 'closed'
}

/** A status headline: «Unido a otro · Abierto» when the report follows a main issue. */
function headlineOf(entry: ReportEntry): { headline: string; sign: ReportSign } {
  const { headline, state } = describeReportStatus(entry)
  const followed = !entry.unavailable && entry.followed
  return {
    headline: state && followed ? `${headline} · ${issueStateWord(state)}` : headline,
    sign: signOf(state),
  }
}

export interface ReportRow {
  number: number
  /** Null when it was not saved and the issue is gone: the row says «Reporte #901». */
  title: string | null
  sign: ReportSign
  status: string
  /** The last thing said, or why there is nothing to say. */
  line: string | null
  date: string
  isNew: boolean
}

/** When something last happened in it. */
function activityAt(entry: ReportEntry): string {
  const dates = entry.unavailable
    ? []
    : [entry.lastMessage?.createdAt ?? '', entry.statusChangedAt ?? '']
  return [entry.submittedAt, ...dates].reduce((last, date) => (date > last ? date : last))
}

function reportRow(entry: ReportEntry): ReportRow {
  const { headline, sign } = headlineOf(entry)
  const isNew = entry.hasUpdates
  const at = activityAt(entry)
  const thisYear = at.startsWith(String(new Date().getFullYear()))
  return {
    number: entry.number,
    title: entry.title,
    sign: isNew && sign === 'open' ? 'new' : sign,
    status: headline,
    line: lastLine(entry),
    date: thisYear ? formatDayMonth(at) : formatShortDate(at),
    isNew,
  }
}

export interface DetailStatus {
  headline: string
  sign: ReportSign
  /** Title of the main issue the report follows, when it was closed as a duplicate. */
  duplicateOf: string | null
  warning: string | null
  /** The issue whose thread is shown, on GitHub. */
  link: { href: string; number: number } | null
}

/** `threadIssue` is the issue whose thread the detail shows (the main one when followed). */
export function detailStatus(entry: ReportEntry, threadIssue: ReportIssueRef | null): DetailStatus {
  const description = describeReportStatus(entry)
  const { headline, sign } = headlineOf(entry)
  if (entry.unavailable) {
    return { headline, sign, duplicateOf: null, warning: description.warning, link: null }
  }
  const followed = entry.followed
  const target = threadIssue ?? followed ?? entry
  return {
    headline,
    sign,
    duplicateOf: followed?.title ?? null,
    warning: description.warning,
    link: { href: target.url, number: target.number },
  }
}

/** «Enviado el 18 de octubre de 2026». */
export function sentLine(entry: ReportEntry): string {
  return `Enviado el ${formatLongDate(entry.submittedAt)}`
}

function inlineText(nodes: readonly InlineNode[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text' || node.type === 'code') return node.value
      return node.type === 'image' ? '' : inlineText(node.children)
    })
    .join('')
}

function blockText(block: BlockNode): string {
  if (block.type === 'paragraph' || block.type === 'heading') return inlineText(block.children)
  if (block.type === 'list') return block.items.map((item) => inlineText(item.children)).join(', ')
  // What it quotes or the code it pastes is not the answer.
  return ''
}

/** The last message on one line, without its Markdown, or the reason there is none. */
function lastLine(entry: ReportEntry): string | null {
  if (entry.unavailable) return describeReportStatus(entry).warning
  const message = entry.lastMessage
  if (message) {
    const plain = parseReportMarkdown(message.text).map(blockText).filter(Boolean).join(' ').trim()
    return plain ? `${message.author}: ${plain}` : `${message.author} ha escrito`
  }
  const { headline, sign } = headlineOf(entry)
  if (sign !== 'open') return headline
  return message === null ? 'Aún sin respuesta' : null
}

/** How the page found a report when it was opened: reading it does not move its row. */
export interface ReportArrival {
  news: boolean
  at: string
}

export function noteArrivals(
  seen: ReadonlyMap<number, ReportArrival>,
  reports: readonly ReportEntry[],
): Map<number, ReportArrival> {
  const next = new Map(seen)
  for (const entry of reports) {
    const before = next.get(entry.number)
    if (!before || (entry.hasUpdates && !before.news))
      next.set(entry.number, { news: entry.hasUpdates, at: activityAt(entry) })
  }
  return next
}

export interface ReportGroup {
  title: string
  rows: ReportRow[]
}

/** The groups that have something, each with its latest activity first. */
export function groupReports(
  reports: readonly ReportEntry[],
  arrivals: ReadonlyMap<number, ReportArrival>,
): ReportGroup[] {
  const groups: Record<'news' | 'open' | 'closed', ReportEntry[]> = {
    news: [],
    open: [],
    closed: [],
  }
  for (const entry of reports) {
    const isOpen = headlineOf(entry).sign === 'open'
    groups[arrivals.get(entry.number)?.news ? 'news' : isOpen ? 'open' : 'closed'].push(entry)
  }
  const at = (entry: ReportEntry) => arrivals.get(entry.number)?.at ?? activityAt(entry)
  const group = (title: string, entries: ReportEntry[]): ReportGroup => ({
    title,
    rows: entries.sort((a, b) => at(b).localeCompare(at(a))).map(reportRow),
  })
  return [
    group('Novedades', groups.news),
    group('En marcha', groups.open),
    group('Cerrados', groups.closed),
  ].filter(({ rows }) => rows.length > 0)
}
