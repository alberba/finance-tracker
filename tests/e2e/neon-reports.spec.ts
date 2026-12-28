import type { Page } from '@playwright/test'
import { test, expect } from './fixtures'
import {
  ISSUE_URL,
  mockReportsApi,
  reportDetail,
  reportEntry,
  threadItem,
} from './pages/reports-api'

/**
 * «Mis reportes» (#448), desktop. GitHub is never called: `/api/reports` is faked.
 */
test.use({ viewport: { width: 1440, height: 900 } })

const section = (page: Page) => page.locator('#reports')

test.describe('Mis reportes', () => {
  test(
    'crea un reporte, lo ve en la lista, abre su hilo y añade una aclaración',
    { tag: '@smoke' },
    async ({ page, tracker }) => {
      let created = false
      await mockReportsApi(page, {
        list: () => (created ? [reportEntry()] : []),
        detail: () => reportDetail({ thread: [threadItem()] }),
      })
      await page.route('**/api/issues/report', (route) => {
        created = true
        return route.fulfill({
          status: 201,
          json: {
            ok: true,
            issueNumber: 901,
            issueUrl: `${ISSUE_URL}/901`,
            tracked: true,
          },
        })
      })

      await tracker.openReports()
      await expect(section(page).getByText('Aún no has enviado ningún reporte.')).toBeVisible()

      await section(page).getByRole('button', { name: 'Crear reporte' }).click()
      await expect(tracker.issueReportDialog).toBeVisible()
      await tracker.issueReportDialog.getByLabel('Resumen').fill('El gráfico no respeta el filtro')
      await tracker.issueReportDialog.getByRole('button', { name: 'Crear reporte' }).click()
      await tracker.issueReportStatus().getByRole('link', { name: 'Ver en Mis reportes' }).click()

      // The list shows it and its thread is open.
      await expect(page).toHaveURL(/\/reportes\?reporte=901/)
      const entry = section(page).locator('[data-report-entry="901"]')
      await expect(entry).toContainText(reportEntry().title)
      await expect(entry).toContainText('Abierto')
      await expect(entry).toHaveAttribute('aria-current', 'true')
      const detail = section(page).locator('[data-report-detail]')
      await expect(detail.getByRole('heading', { name: reportEntry().title })).toBeFocused()
      await expect(detail.locator('[data-thread-item="700"]')).toContainText('Lo reproducimos')

      await detail.getByRole('textbox', { name: 'Nueva aclaración' }).fill('Ocurre solo en móvil.')
      await detail.getByRole('button', { name: 'Enviar aclaración' }).click()
      const own = detail.locator('[data-thread-item="555"]')
      await expect(own).toContainText('Ocurre solo en móvil.')
      await expect(own).toContainText('Tú')
      await expect(detail.getByRole('textbox', { name: 'Nueva aclaración' })).toHaveValue('')

      // The URL keeps the open report: a reload lands on the same thread.
      await tracker.reload()
      await expect(section(page).getByRole('heading', { name: reportEntry().title })).toBeVisible()
    },
  )

  test('al abrir un reporte borrado de GitHub, el foco va a su título', async ({
    page,
    tracker,
  }) => {
    const { number, title, submittedAt, lastSeenAt, hasUpdates } = reportEntry()
    await mockReportsApi(page, {
      detail: () =>
        reportDetail({
          report: { number, title, submittedAt, lastSeenAt, hasUpdates, unavailable: true },
          threadIssue: null,
          canComment: false,
        }),
    })
    await tracker.openReports()
    await section(page).locator('[data-report-entry="901"]').click()
    await expect(section(page).getByText('ya no está disponible en GitHub')).toBeVisible()
    await expect(section(page).getByRole('heading', { name: title })).toBeFocused()
  })

  test('conserva la aclaración a medias al cambiar de reporte y de sección y al retirar el diagnóstico', async ({
    page,
    tracker,
  }) => {
    const other = reportEntry({ number: 902, title: 'La hoja «Más» tapa el botón' })
    await mockReportsApi(page, {
      list: () => [reportEntry(), other],
      detail: (number) =>
        reportDetail({
          report: number === 902 ? other : reportEntry(),
          diagnosticExpiresAt: '2026-11-17T08:32:00.000Z',
        }),
    })
    await tracker.openReports(901)
    const detail = section(page).locator('[data-report-detail]')
    const draft = detail.getByRole('textbox', { name: 'Nueva aclaración' })
    await draft.fill('Ocurre al filtrar por')

    await section(page).locator('[data-report-entry="902"]').click()
    await expect(detail.getByRole('heading', { name: other.title })).toBeVisible()
    await expect(draft).toHaveValue('')
    await section(page).locator('[data-report-entry="901"]').click()
    await expect(draft).toHaveValue('Ocurre al filtrar por')

    await tracker.openBudget()
    await page.goBack()
    await expect(draft).toHaveValue('Ocurre al filtrar por')

    await detail.getByText('Lo que enviaste').click()
    await detail.getByRole('button', { name: 'Retirar diagnóstico' }).click()
    await expect(detail.getByText('Diagnóstico disponible')).toBeHidden()
    await expect(draft).toHaveValue('Ocurre al filtrar por')
  })
})
