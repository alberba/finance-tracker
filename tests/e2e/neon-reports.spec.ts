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
})
