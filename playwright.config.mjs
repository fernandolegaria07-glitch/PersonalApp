/**
 * Pruebas de pantallas (Playwright). Se corren con: npm run test:e2e
 * - iphone-webkit: el motor de Safari, como en tu iPhone.
 * - movil-chromium: Chrome en Android.
 * Sin internet: las pruebas bloquean todo lo que no sea la app local (precios en vivo, tipo de cambio).
 */
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    serviceWorkers: 'block',
    locale: 'es-MX',
    timezoneId: 'America/Mexico_City',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node tests/e2e/server.mjs',
    url: 'http://127.0.0.1:4173/index.html',
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: 'iphone-webkit', use: { ...devices['iPhone 13'] } },
    { name: 'movil-chromium', use: { ...devices['Pixel 7'] } },
  ],
});
