import { FinanceTrackerPage } from './FinanceTrackerPage'
import { expect, type Locator, type Page } from '@playwright/test'
export class AuthenticationPage {
  constructor(readonly page: Page) {}
  get sessionNotice(): Locator {
    return this.page.locator('#session-banner')
  }
  private get demoNotice(): Locator {
    return this.page.getByText('Modo demo · datos ficticios')
  }
  async goto(invitation?: string) {
    await this.page.goto(invitation ?? '/login')
    await expect(this.page.getByRole('heading', { name: 'Accede a Finanzas' })).toBeVisible()
    await this.ready()
  }
  /** Looks at the demo from the login and comes back with the browser's Back. */
  async visitDemo() {
    await this.goto()
    await this.page.getByRole('link', { name: /^Explorar la demo/ }).click()
    await this.expectDemo()
    await this.page.goBack()
    await expect(this.page).toHaveURL(/\/login$/)
    await this.ready()
  }
  async expectDemo() {
    await expect(this.demoNotice).toBeVisible()
    await this.ready()
  }
  /** Inside the app with the person's own data, not the demo's. */
  async expectOwnAccount() {
    await expect(this.page).toHaveURL(/\/$/)
    await this.ready()
    await expect(this.demoNotice).toBeHidden()
  }
  async signIn(email: string) {
    await this.submitSignInCode(email)
    await expect(this.page).toHaveURL(/\/$/)
    await this.ready()
  }
  async signInWithPassword(email: string, password: string) {
    await this.page.getByLabel('Correo electrónico').fill(email)
    await this.page.getByLabel('Contraseña', { exact: true }).fill(password)
    await this.page.getByRole('button', { name: 'Entrar en Finanzas', exact: true }).click()
  }
  async submitSignInCode(email: string) {
    await this.page.getByRole('button', { name: 'Código por correo', exact: true }).click()
    await expect(this.page.getByLabel('Código de seis cifras')).toBeDisabled()
    await this.page.getByLabel('Correo electrónico').fill(email)
    await this.page.getByRole('button', { name: 'Enviar código', exact: true }).click()
    await expect(this.page.getByRole('status')).toContainText('Revisa tu correo')
    const code = await this.deliveredCode(email)
    await this.page.getByLabel('Código de seis cifras').fill(code)
    await this.page.getByRole('button', { name: 'Entrar en Finanzas', exact: true }).click()
  }
  async signUp(email: string, password: string) {
    await this.goto()
    await this.page.getByRole('button', { name: 'Crear cuenta', exact: true }).click()
    await this.page.getByLabel('Correo electrónico').fill(email)
    await this.page.getByLabel('Contraseña', { exact: true }).fill(password)
    await this.page
      .getByRole('form', { name: 'Acceso a Finanzas' })
      .getByRole('button', { name: 'Crear cuenta' })
      .click()
    await expect(this.page.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible()
  }
  async verifyByLink(email: string) {
    await this.page.goto((await this.deliveredText(email)).match(/https?:\S+/)![0])
  }
  async verifyByCode(email: string) {
    await this.page.getByText('Prefiero usar un código', { exact: true }).click()
    await this.page.getByRole('button', { name: 'Enviar código', exact: true }).click()
    await expect(this.page.getByLabel('Código de seis cifras')).toBeEnabled()
    await this.page.getByLabel('Código de seis cifras').fill(await this.deliveredCode(email))
    await this.page.getByRole('button', { name: 'Verificar correo', exact: true }).click()
  }
  async recover(email: string) {
    await this.goto()
    await this.page.getByRole('button', { name: 'Recuperar acceso', exact: true }).click()
    await this.chooseNewPassword(email)
  }
  /** From the open «Recupera tu acceso» screen. */
  async chooseNewPassword(email: string) {
    await expect(this.page.getByLabel('Nueva contraseña')).toBeDisabled()
    await expect(this.page.getByLabel('Código de seis cifras')).toBeDisabled()
    await this.page.getByLabel('Correo electrónico').fill(email)
    await this.page.getByRole('button', { name: 'Enviar código', exact: true }).click()
    await expect(this.page.getByRole('status')).toContainText('Revisa tu correo')
    await expect(this.page.getByLabel('Nueva contraseña')).toBeEnabled()
    await this.page.getByLabel('Nueva contraseña').fill('recovered-password-for-e2e')
    await this.page.getByLabel('Código de seis cifras').fill(await this.deliveredCode(email))
    await this.page
      .getByRole('form', { name: 'Acceso a Finanzas' })
      .getByRole('button', { name: 'Recuperar acceso', exact: true })
      .click()
    await expect(this.page).toHaveURL(/\/$/)
    await this.ready()
  }
  async deliveredCode(email: string) {
    return (await this.deliveredText(email)).match(/\b\d{6}\b/)![0]
  }
  private async deliveredText(email: string): Promise<string> {
    const port = Number(process.env.AUTH_TEST_PORT ?? 4466) + 1
    const mail = await this.page.request.get(
      `http://127.0.0.1:${port}/mail?email=${encodeURIComponent(email)}`,
    )
    return (await mail.json()).text
  }
  /** Databases with the user's data left in this browser. */
  async localDatabases(): Promise<string[]> {
    const names = await this.page.evaluate(async () =>
      (await indexedDB.databases()).map((database) => database.name ?? ''),
    )
    return names.filter((name) => name.startsWith('finance-tracker-'))
  }
  async openSecurity() {
    await this.openSettingsPart('Acceso y seguridad')
  }
  async openConnections() {
    await this.openSettingsPart('Conexiones')
  }
  /** What opens a connection, from Conexiones. */
  connection(name: string): Locator {
    return this.page
      .getByRole('list', { name: 'Servicios conectados' })
      .getByRole('button', { name, exact: true })
  }
  private async openSettingsPart(name: string) {
    await new FinanceTrackerPage(this.page).open('settings')
    // Desktop opens it from the side index; the mobile frame opens it
    // on its own screen from the «Ajustes» list.
    const settings = this.page.locator('#settings')
    await settings
      .getByRole('navigation', { name: 'Índice de configuración' })
      .getByRole('link', { name: new RegExp(`^${name}`) })
      .or(
        settings
          .getByRole('navigation', { name: 'Ajustes' })
          .getByRole('button', { name: new RegExp(`^${name}`) }),
      )
      .click()
  }
  /** Creates an invitation as the administrator, from Acceso y seguridad, and returns its link. */
  async createInvitation(): Promise<string> {
    await this.page.getByText('Crear invitación', { exact: true }).click()
    await this.page.getByRole('button', { name: 'Crear enlace', exact: true }).click()
    const link = this.page.getByRole('status').getByRole('link')
    await expect(link).toHaveAttribute('href', /invitation=/)
    return (await link.getAttribute('href'))!
  }
  async ready() {
    await expect(this.page.locator('html[data-finance-ready="true"]')).toBeAttached()
    if (new URL(this.page.url()).pathname !== '/login') {
      await new FinanceTrackerPage(this.page).dismissIntroIfNeeded()
    }
  }
}
