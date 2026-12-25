import { defineConfig, devices } from '@playwright/test'

import { createPlaywrightRuntime, syncSpecs } from './playwright.shared'

export default defineConfig(
  createPlaywrightRuntime({
    port: 4322,
    htmlOutputFolder: 'playwright-report-sync',
    blobOutputDir: 'blob-report-sync',
  }),
  {
    workers: 1,
    testMatch: syncSpecs,
    projects: [
      {
        name: 'chromium',
        use: { ...devices['Desktop Chrome'] },
      },
    ],
  },
)
