import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './tests',
  testMatch: '*.spec.ts',
  timeout: 150_000,
  expect: { timeout: 15_000 },
  workers: 1,
  use: { baseURL: 'http://localhost:5173', actionTimeout: 15_000, trace: 'retain-on-failure' },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], channel: 'chrome' } },
    { name: 'mobile-chromium', grep: /OCR/, use: { ...devices['Pixel 7'], channel: 'chrome' } },
    { name: 'mobile-webkit', grep: /OCR/, use: { ...devices['iPhone 13'] } },
  ],
  webServer: {
    command: 'npm run dev -- --host localhost --strictPort',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 30_000,
  },
})
