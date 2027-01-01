import { test, expect, type APIRequestContext, type BrowserContext } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import fixture from '../unit/fixtures/bitvavo-real-sanitized.json' with { type: 'json' }
import { FinanceTrackerPage } from './pages/FinanceTrackerPage'
import { BitvavoPage } from './pages/BitvavoPage'
import { syncTestHeaders } from './seed-sync'

// Real SQLite and server routes, with only the external Bitvavo HTTP boundary replaced.
test('imports a closed preview, retains exact data after reload and synchronizes another client @smoke', async ({
  browser,
}) => {
  const email = `bitvavo-${randomUUID()}@e2e.test`
  const headers = {
    'X-Test-User-Email': email,
    'X-Test-Bitvavo-History': JSON.stringify(fixture.transactions),
  }
  const context = await browser.newContext({ extraHTTPHeaders: headers })
  const accountId = randomUUID()
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const seeded = await context.request.post('/api/sync', {
      headers: syncHeaders,
      data: {
        commands: [
          {
            commandId: randomUUID(),
            action: 'create',
            entityType: 'account',
            data: {
              id: accountId,
              name: 'Bitvavo EUR',
              kind: 'cash',
              currency: 'EUR',
              openingBalance: 0,
            },
          },
          {
            commandId: randomUUID(),
            action: 'create',
            entityType: 'account',
            data: {
              id: randomUUID(),
              name: 'Crypto',
              kind: 'investment',
              currency: 'EUR',
              openingBalance: 0,
            },
          },
        ],
      },
    })
    expect(seeded.ok()).toBe(true)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    const imported = async (request: APIRequestContext) => {
      const response = await request.get('/api/bootstrap')
      return ((await response.json()).transactions as unknown[]).length
    }
    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(accountId)
    await bitvavo.preview()
    await bitvavo.panel.getByText('Ver 2 operaciones', { exact: true }).click()
    await expect(bitvavo.panel.getByText('0,00008878285', { exact: true })).toBeVisible()
    await bitvavo.confirm()
    await bitvavo.close()
    await expect.poll(() => imported(context.request)).toBe(2)

    // After reloading, a sync recognizes both operations by identity: nothing doubles.
    await bitvavo.tracker.reload()
    await bitvavo.open()
    await expect(bitvavo.status).toHaveText('Sincronizada')
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 0, updated: 0, unchanged: 2, skipped: 0 })
    await bitvavo.close()
    expect(await imported(context.request)).toBe(2)

    const other = await browser.newContext({ extraHTTPHeaders: headers })
    try {
      expect(await imported(other.request)).toBe(2)
      const exported = await other.request.get('/api/data/export')
      const exportedText = await exported.text()
      expect(exportedText).not.toContain('test-secret')
      expect(exportedText).toContain('0.01789334395')
      expect(exportedText).not.toContain('remoteOperation')
      const backup = JSON.parse(exportedText) as {
        integrationConnections: unknown[]
        providerOperations: unknown[]
        movementLinks: unknown[]
      }
      expect(backup.integrationConnections).toHaveLength(1)
      expect(backup.providerOperations).toHaveLength(2)
      expect(backup.movementLinks).toHaveLength(2)
    } finally {
      await other.close()
    }
  } finally {
    await context.close()
  }
})

// After the first import: warnings, a recoverable failure, «Requiere atención»,
// key replacement and disconnection, with the provider replaced by headers.
test('keeps synchronizing after the first import and recovers from a revoked key', async ({
  browser,
}) => {
  const email = `bitvavo-sync-${randomUUID()}@e2e.test`
  const nonEuro = {
    ...fixture.transactions[0],
    transactionId: 'example-usd',
    executedAt: '2020-01-02T10:00:00.000Z',
    priceCurrency: 'USD',
  }
  const headers = {
    'X-Test-User-Email': email,
    'X-Test-Bitvavo-History': JSON.stringify([...fixture.transactions, nonEuro]),
  }
  const context = await browser.newContext({ extraHTTPHeaders: headers })
  const accountId = randomUUID()
  try {
    const seeded = await context.request.post('/api/sync', {
      headers: await syncTestHeaders(context.request, email),
      data: {
        commands: [
          {
            commandId: randomUUID(),
            action: 'create',
            entityType: 'account',
            data: {
              id: accountId,
              name: 'Bitvavo EUR',
              kind: 'cash',
              currency: 'EUR',
              openingBalance: 0,
            },
          },
          {
            commandId: randomUUID(),
            action: 'create',
            entityType: 'account',
            data: {
              id: randomUUID(),
              name: 'Crypto',
              kind: 'investment',
              currency: 'EUR',
              openingBalance: 0,
            },
          },
        ],
      },
    })
    expect(seeded.ok()).toBe(true)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    const imported = async () =>
      ((await (await context.request.get('/api/bootstrap')).json()).transactions as unknown[])
        .length

    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(accountId)
    await bitvavo.preview()
    await bitvavo.confirm()

    // Warning: the non-EUR purchase is skipped with its identity and reason.
    await expect(bitvavo.status).toHaveText('Sincronizada con omitidas')
    const skipped = bitvavo.panel.getByRole('region', { name: 'Operaciones omitidas' })
    await skipped.getByText('1 omitida', { exact: true }).click()
    await expect(skipped.getByText('example-usd')).toBeVisible()
    await expect(skipped).toContainText('Precio y comisión deben estar en EUR.')

    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 0, updated: 0, unchanged: 2, skipped: 1 })

    // Recoverable failure: the provider is down, the last attempt says so.
    await context.setExtraHTTPHeaders({ ...headers, 'X-Test-Bitvavo-Status': '503' })
    await bitvavo.syncNow()
    await expect(bitvavo.status).toHaveText('Falló el último intento')
    await expect(bitvavo.panel.getByRole('button', { name: 'Sincronizar ahora' })).toBeEnabled()

    // A revoked key leaves the connection in «Requiere atención».
    await context.setExtraHTTPHeaders({ ...headers, 'X-Test-Bitvavo-Status': '401' })
    await bitvavo.syncNow()
    await expect(bitvavo.status).toHaveText('Requiere atención')
    await expect(bitvavo.panel.getByRole('button', { name: 'Sincronizar ahora' })).toBeDisabled()

    // Outside the panel it shows too, until there is another key.
    await bitvavo.close()
    await expect(bitvavo.cardAttention).toHaveText('Clave rechazada')
    await bitvavo.tracker.openInvestment()
    await bitvavo.investmentAttention.click()
    await expect(bitvavo.cardAttention).toBeVisible()
    await bitvavo.open()

    await context.setExtraHTTPHeaders(headers)
    await bitvavo.replaceKey()
    await bitvavo.syncNow()
    await expect(bitvavo.status).toHaveText('Sincronizada con omitidas')
    expect(await imported()).toBe(2)
    await expect(bitvavo.cardAttention).toHaveCount(0)

    await bitvavo.disconnect()
    await expect(
      bitvavo.panel.getByRole('button', { name: 'Validar y guardar conexión' }),
    ).toBeAttached()
    expect(await imported()).toBe(2)

    // Reconnecting the same account recognizes the two existing records by identity.
    await bitvavo.connect(accountId)
    await bitvavo.preview()
    await bitvavo.confirm()
    await expect(bitvavo.notice).toContainText('0 movimientos importados')
    expect(await imported()).toBe(2)
  } finally {
    await context.close()
  }
})

const [purchase, sale] = fixture.transactions

async function seedBitvavoScenario(request: APIRequestContext, headers: Record<string, string>) {
  const cashId = randomUUID()
  const investmentId = randomUUID()
  const categoryId = randomUUID()
  const instrumentId = randomUUID()
  const ruleId = randomUUID()
  const seed = await request.post('/api/sync', {
    headers,
    data: {
      commands: [
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'account',
          data: {
            id: cashId,
            name: 'Bitvavo EUR',
            kind: 'cash',
            currency: 'EUR',
            openingBalance: 0,
          },
        },
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'account',
          data: {
            id: investmentId,
            name: 'Crypto',
            kind: 'investment',
            currency: 'EUR',
            openingBalance: 0,
          },
        },
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'category',
          data: { id: categoryId, name: 'Cripto', kind: 'investment' },
        },
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'userInstrument',
          data: {
            id: randomUUID(),
            instrumentId,
            symbol: 'BTC',
            market: 'cripto',
            type: 'crypto',
            currency: 'EUR',
          },
        },
      ],
    },
  })
  expect(seed.ok(), await seed.text()).toBe(true)
  expect(
    ((await seed.json()) as { results: Array<{ status: string }> }).results.map(
      (result) => result.status,
    ),
  ).toEqual(['applied', 'applied', 'applied', 'applied'])
  return { cashId, investmentId, categoryId, instrumentId, ruleId }
}

async function createRecurringRule(
  request: APIRequestContext,
  headers: Record<string, string>,
  ids: {
    cashId: string
    investmentId: string
    categoryId: string
    instrumentId: string
  },
  ruleId: string,
  name: string,
  overrides: Record<string, unknown> = {},
) {
  const created = await request.post('/api/sync', {
    headers,
    data: {
      commands: [
        {
          commandId: randomUUID(),
          action: 'create',
          entityType: 'recurringRule',
          data: {
            id: ruleId,
            name,
            type: 'investment',
            accountId: ids.cashId,
            destinationAccountId: ids.investmentId,
            categoryId: ids.categoryId,
            amount: 6.85,
            currency: 'EUR',
            frequency: 'yearly',
            interval: 1,
            startDate: '2020-01-01',
            endDate: '2020-01-01',
            nextRunDate: '2020-01-01',
            instrumentId: ids.instrumentId,
            side: 'buy',
            units: 0.00008878285,
            unitPrice: 76953,
            fee: 0.01789334395,
            time: '01:00',
            status: 'active',
            ...overrides,
          },
        },
      ],
    },
  })
  expect(created.ok(), await created.text()).toBe(true)
  expect(((await created.json()) as { results: Array<{ status: string }> }).results[0].status).toBe(
    'applied',
  )
}

test('auto-links a recurring occurrence on incremental sync without duplicating the Movement', async ({
  browser,
}) => {
  const email = `bitvavo-recurring-${randomUUID()}@e2e.test`
  const baseHeaders = { 'X-Test-User-Email': email }
  const context = await browser.newContext({
    extraHTTPHeaders: { ...baseHeaders, 'X-Test-Bitvavo-History': JSON.stringify([sale]) },
  })
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const ids = await seedBitvavoScenario(context.request, syncHeaders)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.previewFor(0, 1)
    await bitvavo.confirm()

    await createRecurringRule(
      context.request,
      syncHeaders,
      ids,
      ids.ruleId,
      'Compra BTC recurrente',
    )
    await context.setExtraHTTPHeaders({
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([purchase, sale]),
    })
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 1, updated: 0, unchanged: 1, skipped: 0 })

    const bootstrap = async () =>
      (await (await context.request.get('/api/bootstrap')).json()) as {
        transactions: Array<{
          id: string
          amount: number
          tradeDetail?: { units: number; fee: number }
        }>
        providerOperations: Array<{
          id: string
          externalId: string
          compatibility: string
        }>
        movementLinks: Array<{
          providerOperationId: string
          transactionId: string
          reason: string | null
          confidence: string | null
        }>
        pendingMovements: Array<{
          id: string
          dueDate: string
          status: string
          transactionId: string | null
        }>
      }
    let state = await bootstrap()
    expect(state.transactions).toHaveLength(2)
    expect(state.pendingMovements).toHaveLength(1)
    const occurrence = state.pendingMovements[0]
    expect(occurrence).toMatchObject({
      dueDate: '2020-01-01',
      status: 'confirmed',
    })
    const movement = state.transactions.find((row) => row.id === occurrence.transactionId)!
    expect(movement).toMatchObject({ amount: 6.85 })
    expect(movement.tradeDetail).toMatchObject({ units: 0.00008878285, fee: 0.02 })
    const operation = state.providerOperations.find(
      (row) => row.externalId === purchase.transactionId,
    )!
    expect(operation.compatibility).toBe('compatible')
    expect(
      state.movementLinks.find((link) => link.providerOperationId === operation.id),
    ).toMatchObject({
      transactionId: movement.id,
      reason: 'Ocurrencia recurrente',
      confidence: 'high',
    })

    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 0, updated: 0, unchanged: 2, skipped: 0 })
    state = await bootstrap()
    expect(state.transactions).toHaveLength(2)
    expect(state.pendingMovements).toHaveLength(1)
  } finally {
    await context.close()
  }
})

test('leaves ambiguous recurring occurrences in review and resolves one from the data preview', async ({
  browser,
}) => {
  const email = `bitvavo-review-${randomUUID()}@e2e.test`
  const baseHeaders = { 'X-Test-User-Email': email }
  const context = await browser.newContext({
    extraHTTPHeaders: { ...baseHeaders, 'X-Test-Bitvavo-History': JSON.stringify([sale]) },
  })
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const ids = await seedBitvavoScenario(context.request, syncHeaders)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.previewFor(0, 1)
    await bitvavo.confirm()

    await createRecurringRule(context.request, syncHeaders, ids, randomUUID(), 'Compra BTC A')
    await createRecurringRule(context.request, syncHeaders, ids, randomUUID(), 'Compra BTC B')
    await context.setExtraHTTPHeaders({
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([purchase, sale]),
    })
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 1, updated: 0, unchanged: 1, skipped: 0 })
    const bootstrap = async () =>
      (await (await context.request.get('/api/bootstrap')).json()) as {
        transactions: Array<{ id: string }>
        providerOperations: Array<{
          id: string
          externalId: string
          compatibility: string
          compatibilityReason: string | null
        }>
        movementLinks: Array<{ transactionId: string; reason: string | null }>
        pendingMovements: Array<{
          id: string
          status: string
          transactionId: string | null
        }>
      }
    let state = await bootstrap()
    expect(state.transactions).toHaveLength(1)
    expect(state.pendingMovements).toHaveLength(2)
    expect(state.pendingMovements.every((item) => item.status === 'pending')).toBe(true)
    expect(
      state.providerOperations.find((row) => row.externalId === purchase.transactionId),
    ).toMatchObject({
      compatibility: 'pending_review',
      compatibilityReason: 'Coincide con varios candidatos.',
    })

    await bitvavo.close()
    const tracker = new FinanceTrackerPage(page)
    await tracker.openData()
    await page
      .locator('#data')
      .getByRole('button', { name: /Importar/ })
      .click()
    await page.locator('#data [data-origin="bitvavo"]').click()
    await page
      .locator('[data-data-bitvavo]')
      .getByRole('button', { name: 'Preparar vista previa' })
      .click()
    const select = page.locator('[data-data-bitvavo] select')
    await expect(select.locator('option')).toHaveCount(4)
    const chosen = state.pendingMovements[0].id
    await select.selectOption(chosen)
    await page.locator('[data-data-bitvavo]').getByRole('button', { name: 'Importar 1' }).click()
    await expect(page.locator('[data-import-flow]')).toContainText('Importados 1 movimientos')

    state = await bootstrap()
    expect(state.transactions).toHaveLength(2)
    const resolved = state.pendingMovements.find((item) => item.id === chosen)!
    const untouched = state.pendingMovements.find((item) => item.id !== chosen)!
    expect(resolved).toMatchObject({ status: 'confirmed' })
    expect(untouched).toMatchObject({ status: 'pending', transactionId: null })
    expect(state.transactions.some((row) => row.id === resolved.transactionId)).toBe(true)
    expect(
      state.providerOperations.find((row) => row.externalId === purchase.transactionId),
    ).toMatchObject({ compatibility: 'compatible' })
    expect(
      state.movementLinks.find((link) => link.transactionId === resolved.transactionId),
    ).toMatchObject({ reason: 'Ocurrencia recurrente (resolución explícita)' })
  } finally {
    await context.close()
  }
})

test('resolves an ambiguous operation from the reconciliation inbox without duplicating the Movement', async ({
  browser,
}) => {
  const email = `bitvavo-inbox-${randomUUID()}@e2e.test`
  const baseHeaders = { 'X-Test-User-Email': email }
  const context = await browser.newContext({
    extraHTTPHeaders: { ...baseHeaders, 'X-Test-Bitvavo-History': JSON.stringify([sale]) },
  })
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const ids = await seedBitvavoScenario(context.request, syncHeaders)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.previewFor(0, 1)
    await bitvavo.confirm()
    const reviews = bitvavo.panel.getByRole('link', { name: '1 operación por revisar' })
    await expect(bitvavo.status).toHaveText('Sincronizada')
    await expect(reviews).toHaveCount(0)

    await createRecurringRule(context.request, syncHeaders, ids, randomUUID(), 'Compra BTC A')
    await createRecurringRule(context.request, syncHeaders, ids, randomUUID(), 'Compra BTC B')
    await context.setExtraHTTPHeaders({
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([purchase, sale]),
    })
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 1, updated: 0, unchanged: 1, skipped: 0 })

    const bootstrap = async () =>
      (await (await context.request.get('/api/bootstrap')).json()) as {
        transactions: Array<{ id: string }>
        providerOperations: Array<{
          id: string
          externalId: string
          compatibility: string
        }>
        movementLinks: Array<{
          providerOperationId: string
          transactionId: string
          reason: string | null
        }>
        pendingMovements: Array<{
          id: string
          status: string
          transactionId: string | null
        }>
      }
    const before = await bootstrap()
    expect(before.transactions).toHaveLength(1)
    expect(before.pendingMovements.every((item) => item.status === 'pending')).toBe(true)
    expect(
      before.providerOperations.find((row) => row.externalId === purchase.transactionId),
    ).toMatchObject({ compatibility: 'pending_review' })

    // The purchase is missing in Inversión: what waits shows there, in Conexiones and in the panel.
    await expect(bitvavo.cardAttention).toHaveText('1 operación por revisar')
    await reviews.click()
    const inbox = page.locator('[data-reconciliation-item]')
    await expect(inbox).toHaveCount(1)
    await bitvavo.tracker.openInvestment()
    await expect(bitvavo.investmentAttention).toHaveText('Bitvavo · 1 operación por revisar')
    await bitvavo.investmentAttention.click()
    await expect(inbox).toContainText('Bitvavo')
    await expect(inbox).toContainText('Coincide con varios candidatos.')
    await expect(inbox.locator('[data-reconciliation-candidate]')).toHaveCount(2)
    const chosen = await inbox
      .locator('[data-reconciliation-candidate]')
      .first()
      .getAttribute('data-reconciliation-candidate')
    expect(chosen).toBeTruthy()
    await inbox
      .getByRole('button', { name: /^Vincular a la ocurrencia/ })
      .first()
      .press('Enter')
    await expect(page.locator('[data-reconciliation-item]')).toHaveCount(0)
    await expect(page.locator('[data-reconciliation-notice]')).toContainText('conciliada')
    await expect(page.getByRole('heading', { name: 'Conciliación' })).toBeFocused()
    await bitvavo.tracker.openInvestment()
    await expect(bitvavo.investmentAttention).toHaveCount(0)

    const after = await bootstrap()
    expect(after.transactions).toHaveLength(2)
    expect(after.pendingMovements.find((item) => item.id === chosen)).toMatchObject({
      status: 'confirmed',
    })
    const resolved = after.pendingMovements.find((item) => item.id === chosen)!
    expect(resolved.transactionId).toBeTruthy()
    expect(after.transactions.some((row) => row.id === resolved.transactionId)).toBe(true)
    expect(
      after.providerOperations.find((row) => row.externalId === purchase.transactionId),
    ).toMatchObject({ compatibility: 'compatible' })
    expect(
      after.movementLinks.find((link) => link.transactionId === resolved.transactionId),
    ).toMatchObject({ reason: 'Ocurrencia recurrente (resolución explícita)' })
    expect(after.pendingMovements.filter((item) => item.status === 'pending')).toHaveLength(1)

    await bitvavo.tracker.reload()
    await bitvavo.tracker.openData()
    await expect(page.locator('[data-reconciliation-item]')).toHaveCount(0)
    expect((await bootstrap()).transactions).toHaveLength(2)
  } finally {
    await context.close()
  }
})

test('keeps the Movement of an operation Bitvavo no longer accepts and clears it from the inbox', async ({
  browser,
}) => {
  const email = `bitvavo-keep-${randomUUID()}@e2e.test`
  const baseHeaders = { 'X-Test-User-Email': email }
  const context = await browser.newContext({
    extraHTTPHeaders: {
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([purchase, sale]),
    },
  })
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const ids = await seedBitvavoScenario(context.request, syncHeaders)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.preview()
    await bitvavo.confirm()

    await context.setExtraHTTPHeaders({
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([{ ...purchase, priceCurrency: 'USD' }, sale]),
    })
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ updated: 1, unchanged: 1, skipped: 0 })
    await bitvavo.close()

    const transactions = async () =>
      ((await (await context.request.get('/api/bootstrap')).json()) as { transactions: unknown[] })
        .transactions
    const before = await transactions()
    expect(before).toHaveLength(2)

    await bitvavo.tracker.openData()
    const inbox = page.locator('[data-reconciliation-item]')
    await expect(inbox).toContainText('Precio y comisión deben estar en EUR.')
    await expect(inbox.getByRole('button')).toHaveCount(1)
    await inbox.getByRole('button', { name: /^Mantener el movimiento/ }).click()
    await expect(page.locator('[data-reconciliation-notice]')).toContainText('conciliada')
    await expect(inbox).toHaveCount(0)
    expect(await transactions()).toEqual(before)

    // The next sync gets the same answer from Bitvavo: it does not come back.
    await bitvavo.open()
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ unchanged: 2, skipped: 0 })
    await expect(bitvavo.status).toHaveText('Sincronizada')
    await bitvavo.close()
    const reviewsLoaded = page.waitForResponse('**/api/integrations/reconciliation')
    await bitvavo.tracker.reload()
    await bitvavo.tracker.openData()
    await reviewsLoaded
    await expect(page.locator('[data-reconciliation]')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

// The automatic sync usually gets there first: writing the same purchase again counts it twice.
test('asks before saving by hand a purchase Bitvavo already brought', async ({ browser }) => {
  const email = `bitvavo-twice-${randomUUID()}@e2e.test`
  const context = await browser.newContext({
    extraHTTPHeaders: {
      'X-Test-User-Email': email,
      'X-Test-Bitvavo-History': JSON.stringify([purchase]),
    },
  })
  try {
    const ids = await seedBitvavoScenario(
      context.request,
      await syncTestHeaders(context.request, email),
    )
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    const { tracker } = bitvavo
    const saved = async () =>
      ((await (await context.request.get('/api/bootstrap')).json()).transactions as unknown[])
        .length
    await tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.previewFor(1, 0)
    await bitvavo.confirm()
    await bitvavo.close()

    const writeItAgain = async () => {
      await tracker.fillInvestmentMovement({
        side: 'buy',
        symbol: 'BTC',
        units: 0.00008878285,
        unitPrice: 76953,
        fee: 0.02,
        date: '2020-01-01',
        time: '12:00',
      })
      await tracker.entrySheet.getByRole('button', { name: 'Guardar' }).click()
    }
    const question = page.getByRole('alertdialog', { name: 'Bitvavo ya trajo esta compra' })
    await writeItAgain()
    await question.getByRole('button', { name: 'No apuntarla' }).click()
    await expect(tracker.entrySheet).toBeHidden()
    await expect(page.getByRole('button', { name: 'Nueva operación' })).toBeFocused()
    await tracker.waitForSync()
    expect(await saved()).toBe(1)

    // Two equal purchases on one day can be real.
    await writeItAgain()
    await question.getByRole('button', { name: 'Apuntar igualmente' }).click()
    await expect(tracker.entrySheet).toBeHidden()
    await expect.poll(saved).toBe(2)
    // It was answered: nothing asks again.
    await tracker.reload()
    await tracker.openData()
    await expect(bitvavo.possibleTwins).toHaveCount(0)
  } finally {
    await context.close()
  }
})

/** A purchase Bitvavo executed in two parts, already imported, and the rule that plans its amount, without units. */
async function importedInParts(context: BrowserContext, email: string) {
  const parts = [purchase, { ...purchase, transactionId: 'example-part-2' }]
  await context.setExtraHTTPHeaders({
    'X-Test-User-Email': email,
    'X-Test-Bitvavo-History': JSON.stringify(parts),
  })
  const headers = await syncTestHeaders(context.request, email)
  const ids = await seedBitvavoScenario(context.request, headers)
  const bitvavo = new BitvavoPage(await context.newPage())
  await bitvavo.tracker.goto()
  await bitvavo.open()
  await bitvavo.connect(ids.cashId)
  await bitvavo.previewFor(2, 0)
  await bitvavo.confirm()
  await createRecurringRule(context.request, headers, ids, ids.ruleId, 'Compra semanal BTC', {
    amount: 13.7,
    units: undefined,
    unitPrice: undefined,
    fee: 0.04,
  })
  const state = async () =>
    (await (await context.request.get('/api/bootstrap')).json()) as {
      transactions: Array<{ id: string; description: string }>
      movementLinks: Array<{ transactionId: string }>
      pendingMovements: Array<{ description: string; transactionId: string | null }>
    }
  return { bitvavo, headers, ids, state }
}

test('confirms all but a purchase Bitvavo already brought, and that one with what it brought', async ({
  browser,
}) => {
  const context = await browser.newContext()
  try {
    const { bitvavo, headers, ids, state } = await importedInParts(
      context,
      `bitvavo-same-${randomUUID()}@e2e.test`,
    )
    const { tracker } = bitvavo
    await createRecurringRule(context.request, headers, ids, randomUUID(), 'Otra compra BTC', {
      amount: 100,
      units: 0.0013,
      unitPrice: 76_900,
      fee: 0.03,
    })
    await tracker.goto()
    const card = tracker.dashboardPendingCard
    await expect(card).toContainText('1 compra que Bitvavo ya trajo se confirma aparte.')
    await card.getByRole('button', { name: 'Confirmar 1', exact: true }).click()
    await expect(tracker.pendingCardItems).toHaveCount(1)

    await card.getByRole('button', { name: 'Confirmar Compra semanal BTC' }).click()
    await tracker.importedQuestion.getByRole('button', { name: 'Es la misma' }).click()
    await expect(tracker.importedQuestion).toBeHidden()
    await expect(card).toContainText('Nada por confirmar.')

    const { transactions, movementLinks, pendingMovements } = await state()
    expect(transactions).toHaveLength(3)
    const fulfilled = pendingMovements.find((row) => row.description === 'Compra semanal BTC')
    expect(movementLinks.map((link) => link.transactionId)).toContain(fulfilled?.transactionId)
  } finally {
    await context.close()
  }
})

test('writes on a phone a purchase Bitvavo already brought when it is another one', async ({
  browser,
}) => {
  const context = await browser.newContext()
  try {
    const { bitvavo, headers, state } = await importedInParts(
      context,
      `bitvavo-apart-${randomUUID()}@e2e.test`,
    )
    const { tracker } = bitvavo
    // The panel of the phone frame; what was imported is set up on desktop.
    await bitvavo.page.setViewportSize({ width: 393, height: 780 })
    await tracker.goto()
    await tracker.pendingTrigger.click()
    await tracker.pendingItems.getByRole('button', { name: /^Revisar/ }).click()
    const review = tracker.pendingReview('Compra semanal BTC')
    await review.getByRole('button', { name: 'Confirmar', exact: true }).click()
    await tracker.importedQuestion.getByRole('button', { name: 'Apuntar igualmente' }).click()
    // It asks for what it lacks, and not again whether it is the same one.
    const units = review.getByRole('textbox', { name: 'Títulos de Compra semanal BTC' })
    await expect(units).toBeFocused()
    expect((await state()).transactions).toHaveLength(2)
    await units.fill('0,0001775657')
    await review.getByRole('button', { name: 'Confirmar', exact: true }).click()
    await expect.poll(async () => (await state()).transactions.length).toBe(3)

    const synced = await context.request.post('/api/integrations/bitvavo', {
      headers,
      data: { action: 'sync' },
    })
    expect(synced.ok(), await synced.text()).toBe(true)
    const { transactions, movementLinks, pendingMovements } = await state()
    expect(transactions).toHaveLength(3)
    expect(movementLinks.map((link) => link.transactionId)).not.toContain(
      pendingMovements[0].transactionId,
    )
  } finally {
    await context.close()
  }
})

// Written before what Bitvavo imported reached this device: nobody could ask while saving.
test('asks in Conciliación about purchases written offline that Bitvavo had brought', async ({
  browser,
}) => {
  const email = `bitvavo-offline-twice-${randomUUID()}@e2e.test`
  const history = (...items: unknown[]) => ({
    'X-Test-User-Email': email,
    'X-Test-Bitvavo-History': JSON.stringify(items),
  })
  const context = await browser.newContext({ extraHTTPHeaders: history(purchase) })
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const ids = await seedBitvavoScenario(context.request, syncHeaders)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    const { tracker } = bitvavo
    const stored = async () =>
      (await (await context.request.get('/api/bootstrap')).json()).transactions as Array<{
        date: string
        description: string
      }>
    await tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.previewFor(1, 0)
    await bitvavo.confirm()
    await bitvavo.close()
    await tracker.openInvestment()

    await context.setOffline(true)
    const days = ['2020-01-02', '2020-01-03']
    const synced = await context.request.post('/api/integrations/bitvavo', {
      headers: {
        ...syncHeaders,
        ...history(
          purchase,
          ...days.map((day) => ({
            ...purchase,
            transactionId: `example-${day}`,
            executedAt: `${day}T10:00:00.000Z`,
          })),
        ),
      },
      data: { action: 'sync' },
    })
    expect(synced.ok(), await synced.text()).toBe(true)
    for (const date of days) {
      await tracker.fillInvestmentMovement({
        side: 'buy',
        symbol: 'BTC',
        units: 0.00008878285,
        unitPrice: 76953,
        fee: 0.02,
        date,
        time: '12:00',
      })
      await tracker.entrySheet.getByRole('button', { name: 'Guardar' }).click()
      await expect(tracker.entrySheet).toBeHidden()
    }
    await context.setOffline(false)

    await expect(bitvavo.investmentAttention).toHaveText('Bitvavo · 2 operaciones por revisar')
    expect(await stored()).toHaveLength(5)
    await bitvavo.investmentAttention.click()
    await expect(bitvavo.possibleTwins).toHaveCount(2)
    await bitvavo.possibleTwins
      .getByRole('button', { name: /^Es la misma: Compra BTC del 2 ene/ })
      .press('Enter')
    await expect(bitvavo.possibleTwins).toHaveCount(1)
    await expect(bitvavo.possibleTwins.getByRole('heading')).toBeFocused()
    await bitvavo.possibleTwins
      .getByRole('button', { name: /^Son dos: Compra BTC del 3 ene/ })
      .press('Enter')
    await expect(bitvavo.possibleTwins).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Conciliación' })).toBeFocused()
    await tracker.waitForSync()

    await tracker.reload()
    await tracker.openInvestment()
    await expect(
      tracker.investmentInstrumentRows.or(tracker.investmentAccounts).first(),
    ).toBeVisible()
    await expect(bitvavo.investmentAttention).toHaveCount(0)
    expect((await stored()).map(({ date }) => date).sort()).toEqual([
      '2020-01-01',
      '2020-01-02',
      '2020-01-03',
      '2020-01-03',
    ])
  } finally {
    await context.close()
  }
})

// The server syncs by itself: what it imports reaches a page nobody touches.
test('shows the position of a coin new to the person on a page that was already open', async ({
  browser,
}) => {
  const email = `bitvavo-open-page-${randomUUID()}@e2e.test`
  const baseHeaders = { 'X-Test-User-Email': email }
  const history = (...items: unknown[]) => ({
    ...baseHeaders,
    'X-Test-Bitvavo-History': JSON.stringify(items),
  })
  const context = await browser.newContext({ extraHTTPHeaders: history(purchase) })
  try {
    const syncHeaders = await syncTestHeaders(context.request, email)
    const ids = await seedBitvavoScenario(context.request, syncHeaders)
    const page = await context.newPage()
    const bitvavo = new BitvavoPage(page)
    await bitvavo.tracker.goto()
    await bitvavo.open()
    await bitvavo.connect(ids.cashId)
    await bitvavo.previewFor(1, 0)
    await bitvavo.confirm()
    await bitvavo.close()
    await bitvavo.tracker.openInvestment()
    const instruments = bitvavo.tracker.investmentInstrumentRows
    await bitvavo.tracker.investmentAccounts.getByRole('button', { name: 'Por cuenta' }).click()
    await page
      .getByRole('menu', { name: 'Agrupar por' })
      .getByRole('menuitemradio', { name: 'Instrumento' })
      .click()
    await expect(instruments).toHaveCount(1)

    const noticed = page.waitForResponse(
      async (response) =>
        response.url().includes('/api/changes') &&
        ((await response.json()) as { changes: Array<{ entityType: string }> }).changes.some(
          (change) => change.entityType === 'transaction',
        ),
    )
    const synced = await context.request.post('/api/integrations/bitvavo', {
      headers: {
        ...syncHeaders,
        ...history(purchase, {
          ...purchase,
          transactionId: 'example-new-coin',
          executedAt: '2020-01-02T10:00:00.000Z',
          receivedCurrency: 'SOL',
        }),
      },
      data: { action: 'sync' },
    })
    expect(synced.ok(), await synced.text()).toBe(true)

    await noticed
    await expect(instruments.filter({ hasText: 'SOL' })).toContainText('1 cuenta')
  } finally {
    await context.close()
  }
})
