import { expect, type Page } from '@playwright/test'
import { FinanceTrackerPage } from './FinanceTrackerPage'

/** The Bitvavo panel of Configuración › Conexiones. */
export class BitvavoPage {
  readonly tracker: FinanceTrackerPage
  constructor(readonly page: Page) {
    this.tracker = new FinanceTrackerPage(page)
  }
  get panel() {
    return this.page.getByRole('dialog', { name: 'Bitvavo', exact: true })
  }
  async open() {
    await this.tracker.openSettings('Conexiones')
    await this.page
      .locator('#settings')
      .getByRole('button', { name: 'Bitvavo', exact: true })
      .click()
    await expect(this.panel).toBeVisible()
  }
  async connect(accountId: string) {
    // Without a connection the form comes unfolded.
    const apiKey = this.panel.getByLabel('API key', { exact: true })
    if (!(await apiKey.isVisible())) await this.panel.getByText('Conectar cuenta').click()
    await apiKey.fill('test-key')
    await this.panel.getByLabel('Secreto API').fill('test-secret')
    await this.panel.getByLabel('Cuenta de destino').selectOption(accountId)
    await this.panel.getByLabel('Fecha inicial').fill('2019-01-01')
    const timeZone = this.panel.getByLabel('Zona horaria')
    if (!(await timeZone.isVisible())) await this.panel.getByText('Opciones avanzadas').click()
    await timeZone.fill('Europe/Madrid')
    await this.panel.getByRole('button', { name: 'Validar y guardar conexión' }).click()
    await expect(this.panel.getByRole('button', { name: 'Preparar vista previa' })).toBeVisible()
  }
  async preview() {
    await this.previewFor(1, 1)
  }
  async previewFor(buys: number, sells: number) {
    await this.panel.getByRole('button', { name: 'Preparar vista previa' }).click()
    await expect(
      this.panel.getByRole('heading', {
        name: [
          ...(buys ? [`${buys} ${buys === 1 ? 'compra' : 'compras'}`] : []),
          ...(sells ? [`${sells} ${sells === 1 ? 'venta' : 'ventas'}`] : []),
        ].join(' · '),
      }),
    ).toBeVisible()
  }
  async confirm() {
    await this.panel.getByRole('button', { name: 'Confirmar importación completa' }).click()
    await expect(this.notice).toContainText('movimientos importados')
  }
  /** The outcome of the last action (import, sync, save, disconnect). */
  get notice() {
    return this.panel.locator('[data-bitvavo-notice]')
  }
  get status() {
    return this.panel.locator('[data-bitvavo-status]')
  }
  /** What Conexiones says the service needs; there is none when all is in order. */
  get cardAttention() {
    return this.page.locator('[data-provider-card="bitvavo"] [data-provider-attention]')
  }
  /** The same, on the line of Inversión. */
  get investmentAttention() {
    return this.page.locator('[data-investment-attention]')
  }
  /** Movements written by hand that may be one it brought, in Conciliación. */
  get possibleTwins() {
    return this.page.locator('[data-possible-twin]')
  }
  async syncNow() {
    await this.panel.getByRole('button', { name: 'Sincronizar ahora' }).click()
  }
  /** The sync finished, and «Detalles» counts what it did. */
  async expectSynced(counts: {
    created?: number
    updated?: number
    unchanged?: number
    skipped?: number
  }) {
    await expect(this.notice).toContainText('Sincronización completada')
    const counters = this.panel.getByLabel('Último recuento de sincronización')
    if (!(await counters.isVisible()))
      await this.panel.getByText('Detalles', { exact: true }).click()
    const labels = {
      created: 'Creadas',
      updated: 'Actualizadas',
      unchanged: 'Sin cambios',
      skipped: 'Omitidas',
    }
    for (const [key, total] of Object.entries(counts))
      await expect(
        counters.locator('div').filter({ hasText: labels[key as keyof typeof labels] }),
      ).toHaveText(new RegExp(`${labels[key as keyof typeof labels]}\\s*${total}$`))
  }
  /** Replaces the key keeping every other setting. */
  async replaceKey() {
    await this.panel.getByLabel('API key', { exact: true }).fill('new-key')
    await this.panel.getByLabel('Secreto API').fill('new-secret')
    await this.panel.getByRole('button', { name: 'Guardar conexión', exact: true }).click()
    await expect(this.notice).toContainText('Conexión validada')
    // The form folds; the focus stays on it instead of falling out of the panel.
    await expect(this.panel.getByText('Actualizar conexión', { exact: true })).toBeFocused()
  }
  async disconnect() {
    await this.panel.getByText('Actualizar conexión', { exact: true }).click()
    await this.panel.getByRole('button', { name: 'Desconectar Bitvavo' }).click()
    const dialog = this.page.getByRole('alertdialog', { name: '¿Desconectar Bitvavo?' })
    await dialog.getByRole('button', { name: 'Desconectar', exact: true }).click()
    await expect(this.notice).toContainText('Bitvavo desconectado')
  }
  async close() {
    await this.panel.getByRole('button', { name: 'Cerrar', exact: true }).last().click()
    await expect(this.panel).toBeHidden()
  }
}
