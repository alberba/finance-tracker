import { test, expect, type APIRequestContext } from '@playwright/test'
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
    await expect(bitvavo.automaticSync).toBeVisible()
    await expect(bitvavo.panel.getByRole('button', { name: 'Sincronizar ahora' })).toBeEnabled()

    // A revoked key leaves the connection in «Requiere atención».
    await context.setExtraHTTPHeaders({ ...headers, 'X-Test-Bitvavo-Status': '401' })
    await bitvavo.syncNow()
    await expect(bitvavo.status).toHaveText('Requiere atención')
    await expect(bitvavo.automaticSync).toBeHidden()
    await expect(bitvavo.panel.getByRole('button', { name: 'Sincronizar ahora' })).toBeDisabled()

    await context.setExtraHTTPHeaders(headers)
    await bitvavo.replaceKey()
    await bitvavo.syncNow()
    await expect(bitvavo.status).toHaveText('Sincronizada con omitidas')
    expect(await imported()).toBe(2)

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

    await createRecurringRule(context.request, syncHeaders, ids, randomUUID(), 'Compra BTC A')
    await createRecurringRule(context.request, syncHeaders, ids, randomUUID(), 'Compra BTC B')
    await context.setExtraHTTPHeaders({
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([purchase, sale]),
    })
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 1, updated: 0, unchanged: 1, skipped: 0 })
    await bitvavo.close()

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

    await bitvavo.tracker.openData()
    const inbox = page.locator('[data-reconciliation-item]')
    await expect(inbox).toHaveCount(1)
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
      .click()
    await expect(page.locator('[data-reconciliation-item]')).toHaveCount(0)
    await expect(page.locator('[data-reconciliation-notice]')).toContainText('conciliada')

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

test('shows fulfilled recurring provenance, local editable fields and rule history', async ({
  browser,
}) => {
  const year = new Date().getUTCFullYear()
  const recurringPurchase = {
    ...purchase,
    transactionId: `recurring-${year}-purchase`,
    executedAt: `${year}-01-01T00:01:00.000Z`,
  }
  const email = `bitvavo-provenance-${randomUUID()}@e2e.test`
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
      {
        amount: 7.5,
        startDate: `${year}-01-01`,
        endDate: null,
        nextRunDate: `${year}-01-01`,
      },
    )
    await context.setExtraHTTPHeaders({
      ...baseHeaders,
      'X-Test-Bitvavo-History': JSON.stringify([recurringPurchase, sale]),
    })
    await bitvavo.syncNow()
    await bitvavo.expectSynced({ created: 1, updated: 0, unchanged: 1, skipped: 0 })
    await bitvavo.close()

    const bootstrap = async () =>
      (await (await context.request.get('/api/bootstrap')).json()) as {
        transactions: Array<{
          id: string
          description: string
          amount: number
          declared: boolean
        }>
        pendingMovements: Array<{
          id: string
          status: string
          transactionId: string | null
          recurringRuleId: string
        }>
      }
    const state = await bootstrap()
    expect(state.transactions).toHaveLength(2)
    const occurrence = state.pendingMovements[0]
    expect(occurrence).toMatchObject({ status: 'confirmed' })
    expect(occurrence.transactionId).toBeTruthy()

    await bitvavo.tracker.openTransactions()
    await bitvavo.tracker.transactionSearch.fill('Compra BTC recurrente')
    const row = bitvavo.tracker.transactionRow('Compra BTC recurrente')
    await expect(row).toBeVisible()
    await row.click()
    const detail = bitvavo.tracker.transactionDetail('Compra BTC recurrente')
    await expect(detail).toBeVisible()
    await expect(detail.locator('[data-provenance-badge="recurring"]')).toHaveText(
      'Recurrente · Cumplida',
    )
    await expect(detail.locator('[data-provenance-badge="provider"]')).toHaveText('Bitvavo')
    const comparison = detail.locator('[data-comparison-row="Importe"]')
    await expect(comparison).toContainText('7,50')
    await expect(comparison).toContainText('6,85')
    const provider = detail.getByRole('group').filter({ hasText: 'Datos de Bitvavo' })
    await expect(provider).toContainText(recurringPurchase.transactionId)
    await detail.locator('[data-provenance-badge="recurring"]').click()
    const historyFromMovement = page.getByRole('dialog', { name: 'Historial de la regla' })
    await expect(historyFromMovement).toBeVisible()
    await expect(historyFromMovement).toContainText('Cumplida y enlazada')
    await historyFromMovement.getByRole('button', { name: 'Cerrar', exact: true }).last().click()
    await expect(historyFromMovement).toBeHidden()

    await detail.getByRole('button', { name: 'Editar' }).click()
    await expect(detail.locator('input[name="amount"]')).toHaveCount(0)
    await expect(detail.locator('[data-movement-locked-fields]')).toContainText('Bitvavo')
    await detail.locator('input[name="description"]').fill('Compra BTC editada')
    await detail.getByRole('switch', { name: 'Declarado' }).click()
    await detail.getByRole('button', { name: 'Guardar' }).click()
    await expect
      .poll(async () => {
        const current = await bootstrap()
        return current.transactions.find((item) => item.id === occurrence.transactionId)
      })
      .toMatchObject({ description: 'Compra BTC editada', declared: true, amount: 6.85 })
    await page.keyboard.press('Escape')

    await bitvavo.tracker.openSettings()
    const ruleRow = page.locator(`[data-settings-investment-rule="${ids.ruleId}"]`)
    await expect(ruleRow).toContainText('Compra BTC recurrente')
    await ruleRow
      .getByRole('button', { name: 'Historial de la regla Compra BTC recurrente' })
      .click()
    const history = page.getByRole('dialog', { name: 'Historial de la regla' })
    await expect(history).toBeVisible()
    await expect(history.locator('[data-rule-history-next]')).toContainText(String(year + 1))
    const historyOccurrence = history.locator(`[data-occurrence-id="${occurrence.id}"]`)
    await expect(historyOccurrence).toHaveAttribute('data-occurrence-status', 'confirmed')
    await expect(historyOccurrence.locator('[data-occurrence-status-label]')).toHaveText(
      'Cumplida y enlazada',
    )
    await expect(historyOccurrence.locator('[data-occurrence-movement]')).toContainText(
      'Compra BTC editada',
    )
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
