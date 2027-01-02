import { expect, type Locator, type Page } from '@playwright/test'

/** Conexiones › Stock Events. The service is never asked: it knows two lists and the tickers it is told. */
export class StockEventsPage {
  readonly root: Locator
  readonly title: Locator
  readonly status: Locator
  readonly keyField: Locator
  /** Stock Events answers; false is a service that is down. */
  up = true
  private answer: Promise<void> = Promise.resolve()

  constructor(private readonly page: Page) {
    this.root = page.locator('[data-settings-part="stock-events"]')
    this.title = page.getByRole('heading', { name: 'Stock Events' })
    this.status = this.root.locator('[data-stockevents-status]')
    this.keyField = this.root.getByLabel(/^Clave (de Stock Events|nueva)$/)
  }

  async simulate(knownTickers: readonly string[] = []): Promise<void> {
    await this.page.route('**/api/stockevents/watchlists', (route) =>
      this.up
        ? route.fulfill({
            json: {
              watchlists: [
                { id: 'lista-1', name: 'Cartera' },
                { id: 'lista-2', name: 'Seguimiento' },
              ],
            },
          })
        : route.fulfill({ status: 502, json: { error: 'No se pudo conectar con Stock Events' } }),
    )
    await this.page.route('**/api/stockevents/check-symbols', async (route) => {
      await this.answer
      const { checks } = route.request().postDataJSON() as {
        checks: Array<{ symbol: string; watchlistId: string }>
      }
      return route.fulfill({
        json: {
          results: checks.map((check) => ({
            ...check,
            status: knownTickers.includes(check.symbol) ? 'detected' : 'not-detected',
          })),
        },
      })
    })
  }

  /** Leaves the ticker checks unanswered until the returned function is called. */
  holdChecks(): () => void {
    let release!: () => void
    this.answer = new Promise((resolve) => (release = resolve))
    return release
  }

  /** Opens it from its card in Conexiones, already on screen. */
  async openFromCard(): Promise<void> {
    await this.page
      .locator('#settings')
      .getByRole('button', { name: /^Stock Events/ })
      .click()
    await expect(this.title).toBeFocused()
  }

  async connect(key = 'se_live_inventada0000111122223f9a'): Promise<void> {
    await this.keyField.fill(key)
    await this.root.getByRole('button', { name: 'Conectar' }).click()
    await expect(this.status).toContainText('Conectado.')
  }

  /** The switch of Opciones that sends what the server imports by itself. */
  get importedTrades(): Locator {
    return this.root.getByRole('switch', { name: /^También las que entran solas/ })
  }

  asset(symbol: string): Locator {
    return this.root.locator('[data-stockevents-asset]').filter({ hasText: symbol })
  }

  /** Opens the popover of an asset, or its sheet on the phone. */
  async openAsset(symbol: string): Promise<Locator> {
    await this.asset(symbol).click()
    const editor = this.page.getByRole('dialog').filter({ hasText: 'Lista de Stock Events' })
    await expect(editor).toBeVisible()
    return editor
  }
}
