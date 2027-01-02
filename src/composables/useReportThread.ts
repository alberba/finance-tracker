/**
 * Ciclo de vida del detalle de un reporte (#340): carga, marca de visto y
 * alta, edición o borrado de aclaraciones. Conserva el texto ante un error y no
 * hace borrado optimista: espera a GitHub.
 */

import { computed, ref, shallowRef, watch, type Ref } from 'vue'

import type { ReportDetail, ThreadItem } from '../domain/reports/report-entry'
import { ApiClientError } from '../lib/client/api-error'
import { runClientHttp } from '../lib/client/runtime'
import {
  deleteReportComment,
  fetchReportDetail,
  markReportSeen,
  patchReportComment,
  postReportComment,
  type NewReportCommentInput,
  type ReportCommentUpdateInput,
} from '../services/reports-api'
import { useReportsStore } from '../stores/reports'

export type ReportThreadStatus = 'idle' | 'loading' | 'ready' | 'error' | 'notFound' | 'unavailable'

/** Qué acción del hilo falló: cada una muestra su error en su sitio. */
export interface ThreadFailure {
  action: 'add' | 'update' | 'remove'
  message: string
}

const GENERIC_ERROR = 'Algo ha fallado. Inténtalo de nuevo.'

function messageOf(cause: unknown): string {
  return cause instanceof ApiClientError ? cause.message : GENERIC_ERROR
}

export function useReportThread(issueNumber: Ref<number | null>) {
  const reportsStore = useReportsStore()
  const detail = shallowRef<ReportDetail | null>(null)
  const status = ref<ReportThreadStatus>('idle')
  /** Error de la carga del reporte. */
  const error = shallowRef('')
  const failure = shallowRef<ThreadFailure | null>(null)
  /** Mutaciones en vuelo por número de reporte: el compositor de B no se bloquea por A. */
  const pendingIssues = shallowRef<ReadonlySet<number>>(new Set())
  const pending = computed(
    () => issueNumber.value !== null && pendingIssues.value.has(issueNumber.value),
  )
  let requestToken = 0

  function setPending(number: number, value: boolean): void {
    const next = new Set(pendingIssues.value)
    if (value) next.add(number)
    else next.delete(number)
    pendingIssues.value = next
  }

  function reset(): void {
    detail.value = null
    status.value = 'idle'
    error.value = ''
    failure.value = null
  }

  async function load(): Promise<void> {
    const number = issueNumber.value
    if (number === null) {
      reset()
      return
    }
    const token = ++requestToken
    status.value = 'loading'
    error.value = ''
    failure.value = null
    try {
      const response = await runClientHttp(fetchReportDetail(number))
      if (token !== requestToken) return
      detail.value = response.detail
      if (response.detail.report.unavailable) {
        status.value = 'unavailable'
        return
      }
      status.value = 'ready'
      void markSeen(number, response.detail.fetchedAt, response.detail.report.hasUpdates)
    } catch (cause) {
      if (token !== requestToken) return
      detail.value = null
      if (cause instanceof ApiClientError && cause.status === 404) {
        status.value = 'notFound'
        return
      }
      error.value = messageOf(cause)
      status.value = 'error'
    }
  }

  /**
   * Marca la lectura en el servidor sin bloquear la vista. Si falla, el estado
   * local se mantiene hasta la próxima carga y no se muestra error ([D4]).
   */
  async function markSeen(number: number, fetchedAt: string, hadUpdates: boolean): Promise<void> {
    reportsStore.markSeenLocally(number, fetchedAt, hadUpdates)
    try {
      await runClientHttp(markReportSeen(number, fetchedAt))
    } catch {
      // Silencioso a propósito: la marca es una mejora, no un requisito.
    }
  }

  function replaceItem(item: ThreadItem): void {
    if (!detail.value) return
    detail.value = {
      ...detail.value,
      thread: detail.value.thread.map((current) => (current.id === item.id ? item : current)),
    }
  }

  /**
   * Ejecuta una mutación del hilo indicado. Si la persona cambia de reporte
   * antes de que responda, el resultado (y el error) no contaminan el hilo B.
   */
  async function mutate<T>(
    number: number,
    action: ThreadFailure['action'],
    call: () => Promise<T>,
  ): Promise<T | null> {
    setPending(number, true)
    if (issueNumber.value === number) failure.value = null
    try {
      return await call()
    } catch (cause) {
      if (issueNumber.value === number) failure.value = { action, message: messageOf(cause) }
      return null
    } finally {
      setPending(number, false)
    }
  }

  /**
   * Mutación sobre el hilo abierto en el momento de invocarla. Devuelve el
   * número y el resultado, o `null` si no hay hilo, la llamada falla o la API
   * responde `ok: false`; en ese caso deja el error solo si sigue siendo el
   * hilo visible.
   */
  async function commit<T extends { ok: true }>(
    action: ThreadFailure['action'],
    call: (number: number) => Promise<T | { ok: false; error: string }>,
  ): Promise<{ number: number; result: T } | null> {
    const number = issueNumber.value
    if (number === null) return null
    const result = await mutate(number, action, () => call(number))
    if (!result) return null
    if (!result.ok) {
      if (issueNumber.value === number) failure.value = { action, message: result.error }
      return null
    }
    return { number, result }
  }

  async function addComment(input: NewReportCommentInput): Promise<boolean> {
    const committed = await commit('add', (number) =>
      runClientHttp(postReportComment(number, input)),
    )
    if (!committed) return false
    const { number, result } = committed
    reportsStore.clearDraft(number, input.requestId)
    // Si la persona ya abrió otro reporte, la aclaración se publicó en A pero no
    // se aplica a la vista actual.
    if (issueNumber.value !== number || !detail.value) return false
    // Un reintento devuelve la ya guardada, que el hilo puede traer si se recargó.
    const others = detail.value.thread.filter((item) => item.id !== result.comment.id)
    detail.value = { ...detail.value, thread: [...others, result.comment] }
    return true
  }

  async function updateComment(
    commentId: number,
    input: ReportCommentUpdateInput,
  ): Promise<boolean> {
    const committed = await commit('update', (number) =>
      runClientHttp(patchReportComment(number, commentId, input)),
    )
    if (!committed) return false
    const { number, result } = committed
    reportsStore.clearEdit(number, commentId, input.text)
    if (issueNumber.value !== number) return false
    replaceItem(result.comment)
    return true
  }

  async function removeComment(commentId: number): Promise<boolean> {
    const committed = await commit('remove', (number) =>
      runClientHttp(deleteReportComment(number, commentId)),
    )
    if (!committed) return false
    const { number } = committed
    if (issueNumber.value !== number || !detail.value) return false
    detail.value = {
      ...detail.value,
      thread: detail.value.thread.filter((item) => item.id !== commentId),
    }
    return true
  }

  watch(issueNumber, () => void load(), { immediate: true })
  watch(detail, (value) => {
    if (value) reportsStore.setLastMessage(value.report.number, value.thread.at(-1) ?? null)
  })

  return {
    detail,
    status,
    error,
    failure,
    pending,
    load,
    addComment,
    updateComment,
    removeComment,
  }
}
