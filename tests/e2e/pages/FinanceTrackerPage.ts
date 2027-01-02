import { expect, type Locator, type Page } from '@playwright/test'

import { fillFigure } from './controls'

/** `--breakpoint-frame` in src/neon/styles/neon.css (61.3125rem): sidebar from here up. */
const FRAME_BREAKPOINT_PX = 981

const SECTION_CONFIG = {
  // «Dashboard» on desktop; the mobile frame names the month over the figure
  // («Te quedan en octubre»).
  dashboard: {
    buttonLabel: 'Dashboard',
    headingText: /^(Dashboard|Te (quedan|quedaron) en \S+( \d{4})?)$/,
  },
  transactions: { buttonLabel: 'Movimientos', headingText: /^Movimientos$/ },
  budget: { buttonLabel: 'Presupuesto', headingText: 'Presupuesto' },
  wealth: { buttonLabel: 'Patrimonio', headingText: /^Patrimonio$/ },
  investment: { buttonLabel: 'Inversión', headingText: /^Inversión$/ },
  goals: { buttonLabel: 'Objetivos', headingText: 'Objetivos' },
  settings: { buttonLabel: 'Configuración', headingText: /^Configuración$/ },
  data: { buttonLabel: 'Datos', headingText: /^Datos$/ },
} as const

export type FinanceSectionId = keyof typeof SECTION_CONFIG

const TX_TYPE_LABEL = {
  income: 'Ingreso',
  expense: 'Gasto',
  saving: 'Ahorro',
  investment: 'Inversión',
} as const

/** "FEBRERO" → "Febrero", as the month picker names it. */
function monthOptionLabel(monthLabel: string): string {
  const lower = monthLabel.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/** "2026-01-31" → "31/01/2026", as the date picker's text field reads it. */
function typedDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-')
  return `${day}/${month}/${year}`
}

interface InvestmentMovementParams {
  date: string
  time: string
  side: 'buy' | 'sell'
  symbol: string
  category?: string
  unitPrice: number
  units: number
  fee: number
  currency?: string
  /** Typed by hand; without it the one proposed stays. */
  exchangeRate?: string
  brokerName?: string
}

export class FinanceTrackerPage {
  constructor(
    private readonly page: Page,
    private readonly options: { preserveSetup?: boolean; preserveTour?: boolean } = {},
  ) {}

  get dashboardSection(): Locator {
    return this.page.locator('#dashboard')
  }

  get transactionsSection(): Locator {
    return this.page.locator('#transactions')
  }

  get transactionSearch(): Locator {
    return this.transactionsSection.getByRole('searchbox', { name: 'Buscar movimientos' })
  }

  get budgetSection(): Locator {
    return this.page.locator('#budget')
  }

  get wealthSection(): Locator {
    return this.page.locator('#wealth')
  }

  get investmentSection(): Locator {
    return this.page.locator('#investment')
  }

  /** The cover's list of accounts, instruments or types, according to the chosen grouping. */
  get investmentAccounts(): Locator {
    return this.investmentSection.locator('[data-investment-accounts]')
  }

  /** The instrument rows of the cover, in the by-instrument and by-type groupings. */
  get investmentInstrumentRows(): Locator {
    return this.investmentAccounts.locator('[data-investment-instrument]')
  }

  /** What the open detail says of a split nobody has reviewed. */
  get splitNotice(): Locator {
    return this.investmentSection.locator('[data-split-notice]')
  }

  /** What each account holds of the open instrument, one row per account. */
  get instrumentPositions(): Locator {
    return this.investmentSection.locator('[data-instrument-position]')
  }

  /** A row of an account's or instrument's movements list, by its visible text (day or operation). */
  investmentMovement(text: string | RegExp): Locator {
    return this.investmentSection.locator('[data-asset-movement]').filter({ hasText: text })
  }

  /** The row that closes an account's positions with the movements that have no instrument. */
  get uninstrumentedPosition(): Locator {
    return this.investmentSection.locator('[data-asset-uninstrumented]')
  }

  get issueReportDialog(): Locator {
    return this.page.getByRole('dialog', { name: 'Reportar' })
  }

  /** What a screen reader hears on entering a page from the menu. */
  get arrivalNotice(): Locator {
    return this.page.locator('[data-arrival-notice]')
  }

  get reportsPage(): Locator {
    return this.page.locator('#reports')
  }

  /** The «Apuntar» sheet (a new movement, or a new investment from Inversión). */
  get entrySheet(): Locator {
    return this.page.getByRole('dialog', { name: /^(Nuevo movimiento|Nueva inversión)$/ })
  }

  get dashboardEntryButton(): Locator {
    return this.section('dashboard').getByRole('button', { name: 'Apuntar', exact: true })
  }

  get transactionsEntryButton(): Locator {
    return this.transactionsSection.getByRole('button', { name: 'Nuevo movimiento', exact: true })
  }

  get investmentEntryButton(): Locator {
    return this.investmentSection.getByRole('button', { name: 'Nueva operación', exact: true })
  }

  /** What shows while ⌘ or Ctrl is held: the shortcut of the entry sheet. */
  get entryShortcutNotice(): Locator {
    return this.page.locator('[data-entry-shortcut]')
  }

  /** The rate of an operation in another currency, in the entry sheet or in a movement's detail. */
  exchangeRateField(form: Locator): Locator {
    return form.getByLabel('Cambio de')
  }

  /** What an operation in another currency adds up to in its own, under its total. */
  operationBreakdown(form: Locator): Locator {
    return form.locator('[data-investment-breakdown]')
  }

  /** A row of the ledger of a movement's detail, by its name. */
  detailField(detail: Locator, name: string): Locator {
    return detail.locator('dl > div').filter({ has: this.page.getByText(name, { exact: true }) })
  }

  entryPickerTrigger(label: string): Locator {
    return this.entrySheet.getByRole('button', { name: label, exact: true })
  }

  entryPicker(label: string): Locator {
    return this.entrySheet.getByRole('dialog', { name: label, exact: true })
  }

  get entrySaveButton(): Locator {
    return this.entrySheet.getByRole('button', {
      name: /^Guardar (movimiento|gasto|ingreso|ahorro|inversión|compra|venta)$/,
    })
  }

  /** The strip with the save button, fixed under the fields. */
  get entryFooter(): Locator {
    return this.entrySaveButton.locator('..')
  }

  /** On a phone the sheet's title is its type, a menu («Gasto ▾»). */
  get entryTypeMenu(): Locator {
    return this.entrySheet.locator('[data-entry-type-menu]')
  }

  /** Chooses the movement's type: four pills on the desktop, the title's menu on a phone. */
  async pickEntryType(label: string) {
    if (await this.entryTypeMenu.isVisible()) {
      await this.entryTypeMenu.getByRole('button').click()
      await this.entrySheet
        .getByRole('menu', { name: 'Tipo de movimiento' })
        .getByRole('menuitemradio', { name: label, exact: true })
        .click()
      return
    }
    await this.entrySheet.getByRole('radio', { name: label, exact: true }).click()
  }

  get entryCalendar(): Locator {
    return this.entrySheet.getByRole('dialog', { name: 'Calendario', exact: true })
  }

  async openEntryCalendar(): Promise<void> {
    await this.entrySheet.getByRole('button', { name: 'Calendario', exact: true }).click()
  }

  async selectEntryAccountingMonth(month: string): Promise<void> {
    // Visible en el alta de escritorio sin abrir el calendario (#573); en móvil vive en el
    // panel de fecha, así que hay que abrirlo para elegir y cerrarlo después: abierto, tapa el
    // botón de guardar de la pantalla completa móvil.
    const select = this.entrySheet.getByRole('combobox', { name: 'Cuenta en el mes' })
    const openedHere = !(await select.isVisible())
    if (openedHere) await this.openEntryCalendar()
    await select.selectOption({ label: month })
    if (openedHere) {
      await this.entryCalendar.press('Escape')
      await expect(this.entryCalendar).toBeHidden()
    }
  }

  /** Rows of the registry, every month shown. */
  get transactionRows(): Locator {
    return this.transactionsSection.locator('[data-tx-ledger] [data-tx-id]')
  }

  transactionRow(description: string): Locator {
    return this.transactionRows.filter({ hasText: description }).first()
  }

  /** The detail panel of a movement, titled with its description. */
  transactionDetail(description: string): Locator {
    return this.page.getByRole('dialog', { name: description })
  }

  /** Abre «Tus reportes» por su ruta real (fuera de las secciones). */
  async openReports(issueNumber?: number) {
    await this.page.goto(`/reportes${issueNumber ? `?reporte=${issueNumber}` : ''}`)
    await expect(this.page.locator('html[data-finance-ready="true"]')).toBeVisible()
    await expect(
      this.reportsPage.getByRole('heading', { name: 'Tus reportes', exact: true }),
    ).toBeVisible()
  }

  async goto() {
    await this.page.goto('/')
    await expect(this.page.locator('html[data-finance-ready="true"]')).toBeVisible()
    await this.dismissIntroIfNeeded()
    await expect(
      this.dashboardSection.getByRole('heading', { name: SECTION_CONFIG.dashboard.headingText }),
    ).toBeVisible()
  }

  /** The service worker marks a page once every file of its build is in the cache. */
  async expectStoredForOffline(path: string) {
    await expect
      .poll(() =>
        this.page.evaluate(
          async (url) => (await caches.match(url))?.headers.get('X-Build') ?? null,
          path,
        ),
      )
      .not.toBeNull()
  }

  async reload() {
    await this.page.reload()
    await expect(this.page.locator('html[data-finance-ready="true"]')).toBeVisible()
    await this.dismissIntroIfNeeded()
    await expect(this.page.locator('[data-finance-workspace]')).toBeVisible()
  }

  async logout() {
    await this.page.getByRole('button', { name: 'Abrir menú de usuario' }).click()
    await this.page.getByRole('button', { name: /Cerrar sesión/ }).click()
  }

  async open(sectionId: FinanceSectionId) {
    const { buttonLabel, headingText } = SECTION_CONFIG[sectionId]
    // Callers often reload or navigate right before this; the nav buttons do
    // nothing until the app has booted.
    await expect(this.page.locator('html[data-finance-ready="true"]')).toBeVisible()
    const section = this.section(sectionId)
    if (!(await section.isVisible())) {
      await this.clickNavButton(buttonLabel, sectionId)
    }
    await expect(section).toBeVisible()
    await expect(section.getByRole('heading', { name: headingText }).first()).toBeVisible()
  }

  async openDashboard() {
    await this.open('dashboard')
  }

  async openTransactions() {
    await this.open('transactions')
  }

  async openBudget() {
    await this.open('budget')
  }

  async openWealth() {
    await this.open('wealth')
  }

  async openInvestment() {
    await this.open('investment')
  }

  async openGoals() {
    await this.open('goals')
  }

  /** Opens Configuración; on desktop, `part` picks an apartado of its index («Recurrentes»). */
  async openSettings(part?: string) {
    await this.open('settings')
    if (part) await this.settingsIndexLink(part).click()
  }

  /** The link of an apartado in the desktop index; its name ends with how much it holds. */
  settingsIndexLink(part: string): Locator {
    return this.section('settings')
      .getByRole('navigation', { name: 'Índice de configuración' })
      .getByRole('link', { name: new RegExp(`^${part}( \\d+)?$`) })
  }

  async openData() {
    await this.open('data')
  }

  /** The section's button in the desktop sidebar. */
  navItem(sectionId: FinanceSectionId): Locator {
    return this.page
      .getByRole('navigation', { name: 'Secciones del tracker' })
      .getByRole('button', { name: SECTION_CONFIG[sectionId].buttonLabel, exact: true })
  }

  section(sectionId: FinanceSectionId): Locator {
    return this.page.locator(`#${sectionId}`)
  }

  /** Highest vertical offset the current section's document can reach. */
  async maxScrollY(): Promise<number> {
    return this.page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)
  }

  async scrollToPageY(top: number) {
    await this.page.evaluate((offset) => {
      window.scrollTo(0, offset)
    }, top)
  }

  async scrollY(): Promise<number> {
    return this.page.evaluate(() => window.scrollY)
  }

  /** The frame's «Reportar» from the frame breakpoint up; the «Más» sheet below it. */
  async startReport() {
    if ((this.page.viewportSize()?.width ?? 0) >= FRAME_BREAKPOINT_PX) {
      await this.page.getByRole('button', { name: 'Reportar', exact: true }).click()
    } else {
      await this.page.getByRole('button', { name: 'Más secciones' }).click()
      await this.page
        .getByRole('dialog', { name: 'Más secciones' })
        .getByRole('button', { name: 'Reportar esta pantalla' })
        .click()
    }
    await expect(this.reportPicker).toBeVisible()
  }

  /** What is being pointed at, «Toda la pantalla» and «Cancelar». */
  get reportPicker(): Locator {
    return this.page.getByRole('group', { name: 'Elegir qué reportar' })
  }

  /** Reports the whole screen. */
  async submitIssueReport(params: { type: 'bug' | 'feature'; text: string }) {
    await this.startReport()
    await this.reportPicker.getByRole('button', { name: 'Toda la pantalla' }).click()
    const form = this.issueReportDialog
    await form
      .getByRole('button', { name: params.type === 'bug' ? 'Algo falla' : 'Una mejora' })
      .click()
    await form.getByRole('textbox').fill(params.text)
    await form.getByRole('button', { name: 'Enviar' }).click()
  }

  issueReportStatus(): Locator {
    return this.issueReportDialog.getByRole('status')
  }

  /**
   * Opens the entry sheet: the FAB on the mobile frame; on desktop the
   * header button of Inversión («Nueva operación») when it is the section on
   * screen, else that of Movimientos («Nuevo movimiento»).
   */
  async openEntrySheet() {
    await expect(this.page.locator('html[data-finance-ready="true"]')).toBeVisible()
    const fab = this.page.locator('[data-fab-apuntar]')
    if (await fab.isVisible()) {
      await fab.click()
    } else if (await this.investmentSection.isVisible()) {
      await this.investmentSection.getByRole('button', { name: 'Nueva operación' }).click()
    } else {
      await this.openTransactions()
      await this.transactionsEntryButton.click()
    }
    await expect(this.entrySheet).toBeVisible()
  }

  /** Picks an option of one of the sheet's pickers (Cuenta, Categoría, Broker…). */
  private async pickEntryOption(label: string, option: string) {
    await this.entryPickerTrigger(label).click()
    const picker = this.entryPicker(label)
    await expect(picker).toBeVisible()
    // A category may also sit among the recent ones: the full list comes last.
    await picker.getByRole('button', { name: option, exact: true }).last().click()
    await expect(picker).toBeHidden()
  }

  get entryDate() {
    return this.entrySheet.getByRole('textbox', { name: 'Fecha', exact: true })
  }

  get entryAmount() {
    return this.entrySheet.getByRole('textbox', { name: 'Importe' })
  }

  get entryNote() {
    return this.entrySheet.getByLabel('Nota')
  }

  /** Types a date in the sheet's date picker. */
  private async pickEntryDate(isoDate: string) {
    const field = this.entryDate
    // On a phone the typed field lives inside the calendar's panel, behind the day's pill.
    const inPanel = !(await field.isVisible())
    if (inPanel) await this.openEntryCalendar()
    await field.fill(typedDate(isoDate))
    await field.press('Enter')
    if (inPanel) await this.entryCalendar.press('Escape')
  }

  /**
   * Records a movement from the entry sheet, a modal on the desktop and a full
   * screen on a phone, with the same fields. `accountLabel` keeps the sheet's
   * account when it is not given.
   */
  async addCustomTransaction(params: {
    date: string
    monthLabel: string
    type: keyof typeof TX_TYPE_LABEL
    categoryLabel: string
    amount: number
    description: string
    accountLabel?: string
  }) {
    await this.openEntrySheet()
    const sheet = this.entrySheet
    const month = monthOptionLabel(params.monthLabel)
    await this.pickEntryType(TX_TYPE_LABEL[params.type])
    await this.entryAmount.fill(String(params.amount))
    if (params.accountLabel) await this.pickEntryOption('Cuenta', params.accountLabel)
    await this.pickEntryOption('Categoría', params.categoryLabel)
    await this.entryNote.fill(params.description)
    await this.pickEntryDate(params.date)
    await this.selectEntryAccountingMonth(month)
    await this.entrySaveButton.click()
    await expect(sheet).toBeHidden()
  }

  /** Records a buy or a sale from «Apuntar» inside Inversión. */
  async addInvestmentMovement(params: InvestmentMovementParams) {
    await this.fillInvestmentMovement(params)
    await this.saveInvestmentMovement()
  }

  /** Opens «Apuntar» inside Inversión and fills it, without saving. */
  async fillInvestmentMovement(params: InvestmentMovementParams) {
    await this.openInvestment()
    await this.openEntrySheet()
    const sheet = this.entrySheet
    await sheet
      .getByRole('radiogroup', { name: 'Operación' })
      .getByRole('radio', { name: params.side === 'buy' ? 'Compra' : 'Venta' })
      .click()
    await sheet.getByLabel('Símbolo').fill(params.symbol)
    for (const [label, value] of [
      ['Títulos', params.units],
      ['Precio', params.unitPrice],
      ['Comisión', params.fee],
    ] as const) {
      if ((this.page.viewportSize()?.width ?? 0) >= FRAME_BREAKPOINT_PX)
        await sheet.getByLabel(label, { exact: true }).fill(String(value))
      else await fillFigure(sheet, label, String(value))
    }
    await this.operationDetails(sheet).click()
    if (params.brokerName) await this.pickEntryOption('Broker', params.brokerName)
    if (params.category) await this.pickEntryOption('Categoría', params.category)
    await this.pickEntryDate(params.date)
    await sheet.getByLabel('Hora').fill(params.time)
    if (params.currency) await sheet.getByLabel('Moneda').selectOption(params.currency)
    if (params.exchangeRate) await this.exchangeRateField(sheet).fill(params.exchangeRate)
  }

  /** The row of an operation that unfolds its accounts, category and time. */
  operationDetails(form: Locator): Locator {
    return form.getByRole('button', { name: /^Cuentas, categoría y hora/ })
  }

  async saveInvestmentMovement() {
    await this.entrySheet.getByRole('button', { name: 'Guardar' }).click()
    await expect(this.entrySheet).toBeHidden()
  }

  /** Adds a cash account from Configuración, with its panel. */
  async addAccount(params: { name: string; openingBalance?: number }) {
    await this.openSettings('Cuentas')
    const settings = this.section('settings')
    await settings.getByRole('button', { name: 'Añadir cuenta' }).click()
    const panel = this.page.getByRole('dialog', { name: 'Nueva cuenta' })
    await panel.getByLabel('Nombre').fill(params.name)
    await panel.getByLabel(/^Saldo a 1 de enero de /).fill(String(params.openingBalance ?? 0))
    await panel.getByRole('button', { name: 'Añadir' }).click()
    await expect(panel).toBeHidden()
    await expect(
      settings.getByRole('button', { name: `Eliminar ${params.name}`, exact: true }),
    ).toBeVisible()
  }

  /** Unfolds the months the registry keeps behind «Ver … y anteriores». */
  async revealOlderTransactions() {
    const more = this.transactionsSection.getByRole('button', { name: /^Ver .+ y anteriores/ })
    if (await more.isVisible()) {
      await more.click()
    }
  }

  /** The name the page's scroll bar shows beside its thumb while it is dragged. */
  get scrollBubble() {
    return this.page.locator('[data-scroll-bar="page"] [data-scroll-bubble]')
  }

  async expectTransactionDescriptionVisible(description: string) {
    await this.openTransactions()
    await this.revealOlderTransactions()
    await expect(this.transactionRow(description)).toBeVisible()
  }

  /** Opens a movement's detail from the registry and edits it there. */
  async editTransactionByDescription(
    description: string,
    payload: { amount?: number; category?: string; newDescription?: string; date?: string },
  ) {
    await this.openTransactions()
    await this.revealOlderTransactions()
    const row = this.transactionRow(description)
    await expect(row).toBeVisible()
    await row.click()

    const panel = this.transactionDetail(description)
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: 'Editar' }).click()
    if (payload.date) await panel.getByLabel('Fecha').fill(payload.date)
    if (typeof payload.amount === 'number') {
      await panel.getByLabel('Importe').fill(String(payload.amount))
    }
    if (typeof payload.category === 'string') {
      await panel.getByRole('button', { name: 'Categoría' }).click()
      const picker = panel.getByRole('dialog', { name: 'Categoría' })
      // A category may also sit among the recent ones: the full list comes last.
      await picker.getByRole('button', { name: payload.category, exact: true }).last().click()
      await expect(picker).toBeHidden()
    }
    if (typeof payload.newDescription === 'string') {
      await panel.getByLabel('Descripción').fill(payload.newDescription)
    }
    await panel.getByRole('button', { name: 'Guardar' }).click()

    const saved = this.transactionDetail(payload.newDescription ?? description)
    await expect(saved.getByRole('button', { name: 'Editar' })).toBeVisible()
    await this.page.keyboard.press('Escape')
    await expect(saved).toBeHidden()
  }

  async openSubscriptionsTab() {
    await this.openTransactions()
    await this.transactionsSection.getByRole('tab', { name: /^Suscripciones/ }).click()
  }

  /** The subscription detail panel: a form when new or edited, else its name. */
  subscriptionPanel(name: string | RegExp = /^(Nueva|Editar) suscripción$/): Locator {
    return this.page.getByRole('dialog', { name })
  }

  async openNewSubscriptionPanel() {
    await this.openSubscriptionsTab()
    await this.transactionsSection.getByRole('button', { name: 'Nueva suscripción' }).click()
    await expect(this.subscriptionPanel('Nueva suscripción')).toBeVisible()
  }

  async addSubscription(params: {
    name: string
    amount: number
    categoryLabel: string
    frequency: 'weekly' | 'monthly' | 'quarterly' | 'yearly'
    firstChargeDate: string
  }) {
    await this.openNewSubscriptionPanel()
    const panel = this.subscriptionPanel('Nueva suscripción')
    await panel.getByLabel('Nombre').fill(params.name)
    await panel.getByLabel('Importe').fill(String(params.amount))
    await panel.getByLabel('Frecuencia').selectOption(params.frequency)
    await panel.getByLabel('Categoría').selectOption({ label: params.categoryLabel })
    await panel.getByLabel('Primer cobro').fill(params.firstChargeDate)
    await panel.getByRole('button', { name: 'Guardar' }).click()
    await expect(panel).toBeHidden()
  }

  /** Closes the setup wizard and skips the guided tour that follows it, unless preserved. */
  async dismissIntroIfNeeded() {
    // Readiness precedes the setup island's watcher. Wait for its decision
    // rather than racing an isVisible() check against the first presentation.
    const state = this.page.locator('[data-setup-state]')
    await expect(state).not.toHaveAttribute('data-setup-state', 'loading')
    if ((await state.getAttribute('data-setup-state')) === 'open') {
      if (this.options.preserveSetup) return
      const setup = this.page.locator('dialog[data-setup]')
      await setup.getByRole('button', { name: 'Ahora no' }).first().click()
      await expect(setup).toBeHidden()
    }
    if (this.options.preserveTour) return
    const tour = this.page.locator('[data-tour-state]')
    await expect(tour).not.toHaveAttribute('data-tour-state', 'waiting')
    if ((await tour.getAttribute('data-tour-state')) === 'open') {
      await this.page.getByRole('button', { name: 'Saltar el recorrido' }).click()
      await expect(tour).toHaveAttribute('data-tour-state', 'idle')
    }
  }

  /**
   * The shell's global sync state (in the user menu). It does not confirm one
   * concrete operation: wait for the command's own response for that.
   */
  get syncStatus(): Locator {
    return this.page.locator('#sidebar-sync-status')
  }

  /** The sync state always in sight, under the email of the desktop frame's user menu. */
  get menuSyncLine(): Locator {
    return this.page.locator('#save-status')
  }

  /** What takes the place of a page whose data or code could not be downloaded. */
  loadError(message: string): Locator {
    return this.page.getByRole('alert').filter({ hasText: message })
  }

  /** The toast that confirms or rejects the last action. */
  get toast(): Locator {
    return this.page.locator('#toast')
  }

  /** «Por confirmar» in the app bar of whichever frame is showing. */
  get pendingTrigger(): Locator {
    return this.page.locator('[data-pending-trigger]:visible')
  }

  /** The Dashboard's «Por confirmar» card: where the desktop frame lists the pendings. */
  get dashboardPendingCard(): Locator {
    return this.dashboardSection.getByRole('region', { name: 'Por confirmar', exact: true })
  }

  /** The pendings listed in that card. */
  get pendingCardItems(): Locator {
    return this.dashboardPendingCard.locator('[data-dashboard-pending-item]')
  }

  /** A pending reviewed on its own, in the same sheet as the list. */
  pendingReview(description: string): Locator {
    return this.page.getByRole('dialog', { name: description })
  }

  /** «Bitvavo ya trajo esta compra en 2 partes», asked before confirming it. */
  get importedQuestion(): Locator {
    return this.page.getByRole('alertdialog', { name: /ya trajo esta compra en 2 partes$/ })
  }

  /** The open «Por confirmar» sheet, on its list. */
  get pendingSheet(): Locator {
    return this.page.getByRole('dialog', { name: 'Por confirmar' })
  }

  /** The open pendings listed in «Por confirmar» (open it first). */
  get pendingItems(): Locator {
    return this.pendingSheet.locator('[data-pending-item]')
  }

  /**
   * Swipes a pending of the open «Por confirmar» sideways: `long` goes past half the row, which
   * does the action on release; `soft` stops short, which leaves its button open.
   */
  async swipePending(description: string, side: 'left' | 'right', how: 'soft' | 'long') {
    const row = this.pendingItems.filter({ hasText: description })
    // The row takes a press once the sheet has stopped sliding in.
    await row.getByRole('button', { name: /^Revisar/ }).click({ trial: true })
    const box = (await row.boundingBox())!
    const y = box.y + box.height / 2
    const from = side === 'right' ? box.x + 24 : box.x + box.width - 24
    const travel = how === 'long' ? box.width * 0.7 : 60
    await this.page.mouse.move(from, y)
    await this.page.mouse.down()
    await this.page.mouse.move(from + (side === 'right' ? travel : -travel), y, { steps: 6 })
    await this.page.mouse.up()
  }

  /** The sheet that edits a pending before confirming it. */
  get pendingEditSheet(): Locator {
    return this.page.getByRole('dialog', { name: 'Editar y confirmar' })
  }

  /** Opens «Por confirmar», reviews this pending and switches it to editing. */
  async openPendingEdit(description: string) {
    await this.pendingTrigger.click()
    await this.pendingItems
      .filter({ hasText: description })
      .getByRole('button', { name: /^Revisar/ })
      .click()
    await this.page
      .getByRole('dialog', { name: description })
      .getByRole('button', { name: 'Editar' })
      .click()
    await expect(this.pendingEditSheet).toBeVisible()
  }

  /** The rules listed in Configuración → Recurrentes. */
  get recurringRuleRows(): Locator {
    return this.page.locator('#settings [data-settings-rule-id]')
  }

  /** Creates an expense rule from Configuración, with its panel. */
  async addRecurringRule(params: { description: string; amount: number }) {
    await this.openSettings('Recurrentes')
    await this.section('settings').getByRole('button', { name: 'Añadir regla' }).click()
    const panel = this.page.getByRole('dialog', { name: 'Nueva regla' })
    await panel.getByLabel('Descripción').fill(params.description)
    await panel.getByLabel('Importe').fill(String(params.amount))
    await panel.getByRole('button', { name: 'Crear regla' }).click()
    await expect(panel).toBeHidden()
  }

  async waitForSync() {
    // Between two batches it reads «Sincronizado (194 pendientes)».
    const settled = /Sincronizado(?!.*pendiente)/
    const status = this.syncStatus
    await expect(status).toContainText(settled, { timeout: 15000 })
    await this.page.waitForLoadState('networkidle')
    await expect(status).toContainText(settled, { timeout: 15000 })
  }

  /**
   * Clicks the navigation entry for a section, on whichever navigation the
   * viewport shows. `#nav-tabs` holds the sidebar and the bottom bar, and on
   * the mobile frame the secondary sections live in the «Más» sheet; every
   * entry carries `data-section`, so that is the hook.
   */
  private async clickNavButton(buttonLabel: string, sectionId: string) {
    const visibleNavButton = this.page.locator(`#nav-tabs [data-section="${sectionId}"]:visible`)
    if ((await visibleNavButton.count()) > 0) {
      await visibleNavButton.first().click()
      return
    }

    const moreTrigger = this.page.locator('#nav-tabs [data-mobile-more-trigger]:visible')
    if ((await moreTrigger.count()) === 0) {
      throw new Error(
        `No visible navigation entry for "${buttonLabel}" (${sectionId}), and no mobile "Más" trigger to open.`,
      )
    }
    await moreTrigger.first().click()
    const moreMenu = this.page.locator('#mobile-more-menu')
    await expect(moreMenu).toBeVisible()
    await moreMenu.locator(`[data-section="${sectionId}"]`).first().click()
    await expect(moreMenu).toBeHidden()
  }
}
