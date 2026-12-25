import { defineConfig, devices } from '@playwright/test'

import { createPlaywrightRuntime, mobileSpecs, syncSpecs } from './playwright.shared'

export default defineConfig(
  createPlaywrightRuntime({
    port: 4321,
    htmlOutputFolder: 'playwright-report',
    blobOutputDir: 'blob-report',
  }),
  {
    // A scenario owns its isolated user; each CI shard has its own SQLite.
    fullyParallel: true,
    projects: [
      ...[
        { name: 'chromium', device: 'Desktop Chrome' },
        { name: 'firefox', device: 'Desktop Firefox' },
        { name: 'webkit', device: 'Desktop Safari' },
      ].map(({ name, device }) => ({
        name,
        default: name === 'chromium',
        use: { ...devices[device] },
        testIgnore: ['authentication.spec.ts', ...mobileSpecs, ...syncSpecs],
      })),
      {
        name: 'mobile-chrome',
        use: { ...devices['Pixel 5'] },
        testMatch: mobileSpecs,
      },
    ],
  },
)
