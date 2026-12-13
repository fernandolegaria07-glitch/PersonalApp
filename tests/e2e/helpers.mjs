/**
 * Ayudas comunes para las pruebas de pantallas.
 * - Bloquea internet (todo lo que no sea la app local) para que las pruebas den siempre lo mismo.
 * - Falla la prueba si aparece cualquier error de JavaScript en la consola.
 */
import { test as base, expect } from '@playwright/test';

const LOCAL = 'http://127.0.0.1:4173';

/** Bloquea internet, quita la hoja de Compartir y junta los errores de JavaScript de una página. */
export async function preparePage(page, errors) {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const from = m.location()?.url || '';
    // Los intentos de bajar precios/tipo de cambio fallan a propósito (sin internet)
    if (from && !from.startsWith(LOCAL)) return;
    if (/Failed to load resource/.test(m.text()) && !from.startsWith(LOCAL)) return;
    errors.push(`console: ${m.text()}`);
  });
  await page.route((url) => !url.href.startsWith(LOCAL), (route) => route.abort());
  await page.addInitScript(() => {
    // Sin hoja de "Compartir": los respaldos se descargan como archivo
    try {
      Object.defineProperty(Navigator.prototype, 'share', { value: undefined, configurable: true });
      Object.defineProperty(Navigator.prototype, 'canShare', { value: undefined, configurable: true });
    } catch {}
  });
}

export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    await preparePage(page, errors);
    await use(page);
    expect(errors, 'No debe haber errores de JavaScript').toEqual([]);
  },
  /** Abre un "teléfono nuevo" (datos vacíos) con las mismas reglas. */
  freshPhone: async ({ browser }, use, testInfo) => {
    const opened = [];
    const errors = [];
    await use(async () => {
      const { defaultBrowserType, ...options } = testInfo.project.use;
      const context = await browser.newContext({ ...options, baseURL: 'http://127.0.0.1:4173', serviceWorkers: 'block', acceptDownloads: true });
      opened.push(context);
      const page = await context.newPage();
      await preparePage(page, errors);
      return page;
    });
    for (const c of opened) await c.close();
    expect(errors, 'No debe haber errores de JavaScript (teléfono nuevo)').toEqual([]);
  },
});
export { expect };

export async function openApp(page) {
  await page.goto('/index.html');
  await expect(page.locator('main')).toContainText('Patrimonio total', { ignoreCase: true });
}

export async function goTab(page, tab) {
  await page.click('#btn-menu');
  await page.click(`[data-drawer-tab="${tab}"]`);
  await expect(page.locator('main')).not.toContainText('Cargando…');
}

export async function closeModal(page) {
  await page.click('#close-modal');
}

/** Captura un ingreso o gasto con el botón rápido del Resumen. */
export async function capture(page, kind, { concept, amount, secondary, liability = false }) {
  await goTab(page, 'resumen');
  await page.click(`[data-quick="${kind}"]`);
  await page.fill('#tx-concept', concept);
  await page.fill('#tx-amount', String(amount));
  if (secondary) await page.selectOption('#tx-secondary', secondary);
  await page.locator('#tx-form [type=submit]').click();
  if (liability) {
    // Al mover una deuda (tarjeta, préstamo) la app ofrece programar un recordatorio de pago
    await expect(page.locator('#modal-sheet')).toContainText('recordatorio');
    await page.click('#skip-pa, #btn-skip-alert');
  }
  await expect(page.locator('#modal-backdrop')).toBeHidden();
}

/** Cuentas T: la partida doble debe cuadrar. Devuelve el texto "Debe: $X". */
export async function expectLedgerBalanced(page, debe) {
  await goTab(page, 'contabilidad');
  const main = page.locator('main');
  await expect(main).toContainText('Partida doble cuadrada');
  if (debe) {
    await expect(main).toContainText(`Debe: ${debe}`);
    await expect(main).toContainText(`Haber: ${debe}`);
  }
}

export async function openSettings(page) {
  await page.click('#btn-settings');
  await expect(page.locator('#modal-sheet')).toContainText('Seguridad y respaldos', { ignoreCase: true });
}

/** Escribe un PIN en el teclado de la pantalla de bloqueo. */
export async function typePin(page, pin) {
  for (const d of pin) await page.click(`#lock-screen [data-k="${d}"]`);
  await page.click('#lock-screen [data-k="ok"]');
}
