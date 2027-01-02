/** Store de «Tus reportes» (#340): lista paginada, novedades y marca local de lectura. */

import { defineStore } from 'pinia'
import { reactive, ref, shallowRef } from 'vue'

import type { ReportEntry, ReportMessage } from '../domain/reports/report-entry'
import { newId } from '../lib/client/ids'
import { ApiClientError } from '../lib/client/api-error'
import { runClientHttp } from '../lib/client/runtime'
import { fetchReports } from '../services/reports-api'

/** Aclaración sin enviar. */
export interface ReportDraft {
  text: string
  files: { id: number; file: File }[]
  /** Cambia con el contenido: reintentar lo mismo no lo guarda dos veces. */
  requestId: string
}

/** Aclaración ya enviada que se está editando. */
export interface ReportEdit {
  commentId: number
  text: string
  /** URL de los adjuntos que conserva. */
  kept: string[]
  files: { id: number; file: File }[]
}

const emptyDraft = (): ReportDraft => ({ text: '', files: [], requestId: newId() })

export type ReportsStatus = 'idle' | 'loading' | 'ready' | 'error'

export const useReportsStore = defineStore('reports', () => {
  const reports = shallowRef<ReportEntry[]>([])
  const status = ref<ReportsStatus>('idle')
  const error = shallowRef('')
  const hasMore = ref(false)
  const nextCursor = shallowRef<string | null>(null)
  const fetchedAt = shallowRef<string | null>(null)
  /** Lo calcula el servidor sobre todas las filas, no solo sobre la página cargada. */
  const unseenCount = ref(0)
  const loadingMore = ref(false)
  const loadMoreError = shallowRef('')

  /** Por número de reporte: siguen al abrir otro reporte o cambiar de sección. */
  const drafts = reactive(new Map<number, ReportDraft>())
  const edits = reactive(new Map<number, ReportEdit>())

  let pending: Promise<void> | null = null
  let pendingMore: Promise<void> | null = null
  /** Una recarga invalida las páginas que se estaban añadiendo. */
  let generation = 0

  /**
   * Carga la primera página; dos llamadas simultáneas comparten una sola petición.
   * Con una lista ya cargada, la recarga va por detrás sin volver a «cargando».
   */
  function refresh(options: { force?: boolean } = {}): Promise<void> {
    if (pending) return pending
    if (reports.value.length === 0 || (options.force && status.value !== 'ready')) {
      status.value = 'loading'
    }
    error.value = ''
    loadMoreError.value = ''
    generation += 1

    pending = runClientHttp(fetchReports())
      .then((response) => {
        reports.value = response.reports
        hasMore.value = response.hasMore
        nextCursor.value = response.nextCursor
        if (response.unseenCount !== undefined) unseenCount.value = response.unseenCount
        fetchedAt.value = response.fetchedAt
        status.value = 'ready'
      })
      .catch((cause: unknown) => {
        error.value =
          cause instanceof ApiClientError ? cause.message : 'No se pudieron cargar tus reportes.'
        status.value = 'error'
      })
      .finally(() => {
        pending = null
      })

    return pending
  }

  /** Añade la página siguiente sin ocultar la lista si falla. */
  function loadMore(): Promise<void> {
    if (pendingMore) return pendingMore
    const cursor = nextCursor.value
    if (!cursor) return Promise.resolve()

    loadMoreError.value = ''
    loadingMore.value = true
    const requested = generation
    pendingMore = runClientHttp(fetchReports({ cursor }))
      .then((response) => {
        if (requested !== generation) return
        const known = new Set(reports.value.map((report) => report.number))
        reports.value = [
          ...reports.value,
          ...response.reports.filter((report) => !known.has(report.number)),
        ]
        hasMore.value = response.hasMore
        nextCursor.value = response.nextCursor
      })
      .catch((cause: unknown) => {
        if (requested !== generation) return
        loadMoreError.value =
          cause instanceof ApiClientError ? cause.message : 'No se pudieron cargar más reportes.'
      })
      .finally(() => {
        loadingMore.value = false
        pendingMore = null
      })

    return pendingMore
  }

  /**
   * Apaga «Nuevo» y los avisos sin esperar al servidor.
   *
   * El contador es global, pero la lista solo trae una página: al abrir un
   * reporte por enlace directo (o después de «Cargar más») puede no estar
   * cargado. En ese caso `hadUpdates` —el `hasUpdates` del detalle— decide si
   * hay que descontar; sin él no se toca el contador para no inventar bajadas.
   */
  function markSeenLocally(issueNumber: number, seenAt?: string, hadUpdates?: boolean): void {
    const target = reports.value.find((report) => report.number === issueNumber)
    const wasUnseen = target ? target.hasUpdates : (hadUpdates ?? false)
    if (wasUnseen) unseenCount.value = Math.max(0, unseenCount.value - 1)
    reports.value = reports.value.map((report) =>
      report.number === issueNumber
        ? { ...report, hasUpdates: false, lastSeenAt: seenAt ?? report.lastSeenAt }
        : report,
    )
  }

  /** Lo escrito, editado o borrado con el reporte abierto se ve en su fila al cerrarlo. */
  function setLastMessage(issueNumber: number, lastMessage: ReportMessage | null): void {
    reports.value = reports.value.map((report) =>
      report.number === issueNumber && !report.unavailable ? { ...report, lastMessage } : report,
    )
  }

  function draftFor(issueNumber: number): ReportDraft {
    if (!drafts.has(issueNumber)) drafts.set(issueNumber, emptyDraft())
    return drafts.get(issueNumber)!
  }

  /** Tras enviarla; si se siguió escribiendo mientras tanto, lo nuevo se queda. */
  function clearDraft(issueNumber: number, requestId: string): void {
    const draft = draftFor(issueNumber)
    if (draft.requestId === requestId) Object.assign(draft, emptyDraft())
  }

  /** Tras guardarla; si se siguió escribiendo mientras tanto, lo nuevo se queda. */
  function clearEdit(issueNumber: number, commentId: number, text: string): void {
    const edit = edits.get(issueNumber)
    if (edit?.commentId === commentId && edit.text.trim() === text) edits.delete(issueNumber)
  }

  return {
    reports,
    status,
    error,
    hasMore,
    fetchedAt,
    unseenCount,
    loadingMore,
    loadMoreError,
    refresh,
    loadMore,
    markSeenLocally,
    setLastMessage,
    draftFor,
    clearDraft,
    edits,
    clearEdit,
  }
})
